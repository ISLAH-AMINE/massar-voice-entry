/**
 * Thin wrapper over the Web Speech API (Chrome / Edge).
 * - lang "ar-MA", continuous, interim results, 5 alternatives per phrase
 * - keeps listening: Chrome ends the session after silence, so we restart
 *   while the user wants to listen (with a guard against restart loops)
 * - restart(): drop whatever is being heard and start fresh («عاود», ↻)
 * - watchdog: background chatter can keep a phrase "open" forever (no final
 *   result ever arrives) → restart automatically
 * - push-to-talk: holdStart()/holdEnd() listen only while a button is held
 * - noise suppression (desktop only): where Chrome accepts a MediaStreamTrack in
 *   start(), feed it a mic track with echo cancellation + noise suppression + AGC
 *
 * Phones (Android Chrome) behave differently:
 * - opening the mic ourselves (getUserMedia) takes it away from the speech engine,
 *   so on mobile we never do: the engine opens the mic itself
 * - continuous=true is ignored: every phrase (or silence) ends the session, so a
 *   normal end is not counted as a failure, and the restart waits a moment
 *   (an immediate start() is often refused with InvalidStateError)
 */
export type VoiceState = 'listening' | 'idle' | 'error';
export interface FinalResult {
  alternatives: string[];
  /** 0..1 as reported by the engine; 0 = not reported */
  confidence: number;
}

/** A phrase still open after this long is chatter keeping the engine busy. */
const STUCK_MS = 12_000;
/** Mobile: wait this long after onend before starting again. */
const MOBILE_RESTART_MS = 250;
/** Mobile: a session that ends this fast without hearing anything is a failure, even without an error. */
const MOBILE_QUICK_END_MS = 1_000;
/** Restart-loop guard: this many counted ends within the window stops listening. */
const MAX_RESTARTS = 6;
const RESTART_WINDOW_MS = 10_000;

/** Phone / tablet: touch screen or Android. */
export function isMobileDevice(): boolean {
  try {
    if (/Android/i.test(navigator.userAgent)) return true;
    return !!window.matchMedia?.('(pointer: coarse)').matches;
  } catch {
    return false;
  }
}

export class Recognizer {
  onInterim: (text: string) => void = () => {};
  onFinal: (result: FinalResult) => void = () => {};
  onState: (state: VoiceState, message?: string) => void = () => {};
  /** called when the watchdog restarts a stuck phrase */
  onStuck: () => void = () => {};
  /** raw engine events (start / end / error codes) for the on-screen debug line */
  onDebug: (line: string) => void = () => {};

  /** request a cleaned-up mic track (noise suppression, desktop only); falls back automatically */
  noiseSuppression = true;
  readonly mobile: boolean;

  private rec: any;
  private want = false;
  private running = false;
  private manualRestart = false;
  private restarts: number[] = [];
  private openSince = 0; // when the current (non-final) phrase started
  private watchdog?: number;
  private restartTimer?: number;
  private retries = 0; // mobile: start() refused right after onend
  private startedAt = 0;
  private heard = false; // got any result in this session
  private failed = false; // a real error happened in this session
  private track: MediaStreamTrack | null = null;
  private trackSupported: boolean | null = null; // null = not tried yet

  static supported(): boolean {
    return !!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
  }

  constructor(lang = 'ar-MA', mobile = isMobileDevice()) {
    this.mobile = mobile;
    const C = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    const rec = new C();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 5; // more readings = more chances to find the name

    rec.onstart = () => {
      this.running = true;
      this.retries = 0;
      this.startedAt = Date.now();
      this.heard = false;
      this.failed = false;
      this.onDebug('start' + (this.usingTrack ? ' (track)' : ''));
      this.onState('listening');
    };
    rec.onresult = (e: any) => {
      this.heard = true;
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) {
          const alternatives: string[] = [];
          for (let j = 0; j < r.length; j++) alternatives.push(String(r[j].transcript).trim());
          this.openSince = 0;
          if (alternatives.some(Boolean)) this.onFinal({ alternatives, confidence: Number(r[0].confidence) || 0 });
        } else interim += r[0].transcript;
      }
      interim = interim.trim();
      if (interim && !this.openSince) this.openSince = Date.now();
      if (!interim) this.openSince = 0;
      this.onInterim(interim);
    };
    rec.onerror = (e: any) => {
      this.onDebug('error: ' + String(e.error) + (e.message ? ` — ${e.message}` : ''));
      if (e.error === 'no-speech' || e.error === 'aborted') return; // normal; onend restarts
      if (e.error === 'audio-capture' && this.track) {
        // our cleaned-up track failed: release the mic and let the engine capture it itself
        this.dropTrack('audio-capture');
        return;
      }
      this.failed = true;
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        this.want = false;
        this.onState('error', 'الميكروفون غير مسموح — اسمح به من شريط العنوان');
      } else if (e.error === 'network') {
        this.onState('error', 'التعرف على الصوت يحتاج إلى الإنترنت');
      } else if (e.error === 'language-not-supported') {
        this.want = false;
        this.onState('error', 'لغة ar-MA غير مدعومة في هذا المتصفح');
      } else this.onState('error', String(e.error));
    };
    rec.onend = () => {
      const lasted = this.startedAt ? Date.now() - this.startedAt : 0;
      this.running = false;
      this.openSince = 0;
      this.onInterim('');
      this.onDebug(`end (${(lasted / 1000).toFixed(1)}s${this.heard ? ', heard' : ''}${this.failed ? ', error' : ''})`);
      if (!this.want) {
        this.stopWatchdog();
        return this.onState('idle');
      }
      if (this.manualRestart) {
        this.manualRestart = false; // «عاود» / watchdog: not a failure, don't count it
      } else if (this.countsAsFailure(lasted)) {
        const now = Date.now();
        this.restarts = this.restarts.filter((t) => now - t < RESTART_WINDOW_MS);
        if (this.restarts.length >= MAX_RESTARTS) {
          this.want = false;
          this.stopWatchdog();
          this.onDebug('stopped: too many failed restarts');
          this.onState('error', 'توقف الاستماع (أخطاء متكررة)');
          return;
        }
        this.restarts.push(now);
      }
      this.scheduleBegin();
    };
    this.rec = rec;
  }

  get listening() {
    return this.want;
  }

  private get usingTrack() {
    return !!this.track && this.trackSupported !== false && this.track.readyState === 'live';
  }

  /**
   * Desktop: every unplanned end counts (Chrome keeps a continuous session open, so ends are rare).
   * Mobile: ending after each phrase or a silence is normal; count only real errors, and
   * sessions that die immediately without hearing anything (would otherwise loop forever).
   */
  private countsAsFailure(lasted: number): boolean {
    if (!this.mobile) return true;
    return this.failed || (!this.heard && lasted < MOBILE_QUICK_END_MS);
  }

  /** Continuous mode: listen until stop(). */
  async start() {
    this.want = true;
    this.restarts = [];
    this.retries = 0;
    await this.prepareTrack();
    if (!this.want) return; // stopped while waiting for the mic
    this.begin();
    this.startWatchdog();
  }

  stop() {
    this.want = false;
    this.cancelPendingBegin();
    this.stopWatchdog();
    try {
      this.rec.stop();
    } catch {
      /* not started */
    }
  }

  /** Stop and throw away what is being heard: no result comes after this. */
  cancel() {
    this.want = false;
    this.cancelPendingBegin();
    this.stopWatchdog();
    try {
      this.rec.abort();
    } catch {
      /* not started */
    }
  }

  /** Drop what is being heard right now and start fresh. */
  restart() {
    if (!this.want) return void this.start();
    if (!this.running) return; // between sessions: a restart is already on its way
    this.manualRestart = true;
    this.openSince = 0;
    try {
      this.rec.abort(); // onend → begin()
    } catch {
      this.manualRestart = false;
    }
  }

  /** Push-to-talk: start listening while the button is held … */
  async holdStart() {
    this.want = true;
    await this.prepareTrack();
    if (!this.want) return; // released before the mic was ready
    if (!this.running) this.begin();
  }

  /** … and stop on release; the phrase said so far is still delivered as final. */
  holdEnd() {
    this.want = false;
    this.cancelPendingBegin();
    try {
      this.rec.stop();
    } catch {
      /* not started */
    }
  }

  /** After onend: desktop restarts at once; mobile waits a moment (an immediate start() is often refused). */
  private scheduleBegin(delay = this.mobile ? MOBILE_RESTART_MS : 0) {
    this.cancelPendingBegin();
    if (!delay) return this.begin();
    this.restartTimer = window.setTimeout(() => {
      this.restartTimer = undefined;
      if (this.want && !this.running) this.begin();
    }, delay);
  }

  private cancelPendingBegin() {
    clearTimeout(this.restartTimer);
    this.restartTimer = undefined;
  }

  private begin() {
    try {
      if (this.usingTrack) {
        this.rec.start(this.track);
        this.trackSupported = true;
      } else this.rec.start();
    } catch (e: any) {
      const name = e?.name || String(e);
      this.onDebug('start() threw: ' + name + (e?.message ? ` — ${e.message}` : ''));
      if (name === 'InvalidStateError') {
        // mobile: the previous session hasn't fully closed yet → try again shortly (onend won't come again)
        if (this.mobile && !this.running && this.want && this.retries < 4) {
          this.retries++;
          this.scheduleBegin(MOBILE_RESTART_MS * (this.retries + 1));
        }
        return; // desktop: already running
      }
      if (this.track) {
        // this browser doesn't accept a track: release the mic and use the default capture
        this.dropTrack('start(track) refused');
        try {
          this.rec.start();
        } catch (e2: any) {
          this.onDebug('start() threw: ' + (e2?.name || String(e2)));
        }
      }
    }
  }

  /** Give up on our own mic track for good, and release the microphone so the engine can open it. */
  private dropTrack(why: string) {
    this.trackSupported = false;
    try {
      this.track?.stop();
    } catch {
      /* already stopped */
    }
    this.track = null;
    this.onDebug('mic track released: ' + why);
  }

  private async prepareTrack() {
    if (this.mobile) return; // phones: our own getUserMedia steals the mic from the speech engine
    if (!this.noiseSuppression || this.trackSupported === false || this.track?.readyState === 'live') return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
      this.track = stream.getAudioTracks()[0] ?? null;
    } catch (e: any) {
      this.track = null; // no permission / no device: the engine asks for the mic itself
      this.onDebug('getUserMedia failed: ' + (e?.name || String(e)));
    }
  }

  private startWatchdog() {
    this.stopWatchdog();
    this.watchdog = window.setInterval(() => {
      if (this.want && this.openSince && Date.now() - this.openSince > STUCK_MS) {
        this.onStuck();
        this.restart();
      }
    }, 1000);
  }

  private stopWatchdog() {
    clearInterval(this.watchdog);
    this.watchdog = undefined;
  }
}
