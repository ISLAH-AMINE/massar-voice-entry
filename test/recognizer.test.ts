import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Recognizer } from '../src/voice/recognizer';

/** Stand-in for webkitSpeechRecognition: records start() calls, lets the test fire events. */
class FakeEngine {
  static last: FakeEngine;
  lang = '';
  continuous = false;
  interimResults = false;
  maxAlternatives = 1;
  onstart: any;
  onresult: any;
  onerror: any;
  onend: any;
  starts: (unknown | undefined)[] = [];
  running = false;
  throwOnStart: Error | null = null;
  constructor() {
    FakeEngine.last = this;
  }
  start(track?: unknown) {
    if (this.throwOnStart) {
      const e = this.throwOnStart;
      this.throwOnStart = null;
      throw e;
    }
    if (this.running) throw Object.assign(new Error('already started'), { name: 'InvalidStateError' });
    this.starts.push(track);
    this.running = true;
    this.onstart?.();
  }
  stop() {
    this.end();
  }
  abort() {
    this.end();
  }
  end() {
    if (!this.running) return;
    this.running = false;
    this.onend?.();
  }
  error(code: string) {
    this.onerror?.({ error: code });
  }
  say(text: string) {
    const alt = { transcript: text, confidence: 0.9 };
    const r = Object.assign([alt], { isFinal: true });
    this.onresult?.({ resultIndex: 0, results: [r] });
  }
}

const track = () => ({ readyState: 'live', stop: vi.fn() });
let gum: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  gum = vi.fn(async () => ({ getAudioTracks: () => [track()] }));
  vi.stubGlobal('window', { webkitSpeechRecognition: FakeEngine, setTimeout, clearTimeout, setInterval, clearInterval });
  vi.stubGlobal('navigator', { userAgent: 'test', mediaDevices: { getUserMedia: gum } });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Recognizer on mobile', () => {
  it('never opens the mic itself: start() gets no track', async () => {
    const r = new Recognizer('ar-MA', true);
    await r.start();
    expect(gum).not.toHaveBeenCalled();
    expect(FakeEngine.last.starts).toEqual([undefined]);
  });

  it('restarts ~250 ms after each normal end, without hitting the restart guard', async () => {
    const r = new Recognizer('ar-MA', true);
    const states: string[] = [];
    r.onState = (s) => states.push(s);
    await r.start();
    const e = FakeEngine.last;
    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(2000);
      e.say('بوزيدي');
      e.end(); // Android: session ends after every phrase
      expect(e.starts.length).toBe(i + 1); // not yet restarted
      vi.advanceTimersByTime(250);
      expect(e.starts.length).toBe(i + 2);
    }
    // silence → no-speech → end is normal too
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(5000);
      e.error('no-speech');
      e.end();
      vi.advanceTimersByTime(250);
    }
    expect(r.listening).toBe(true);
    expect(states).not.toContain('error');
  });

  it('still stops after repeated real errors', async () => {
    const r = new Recognizer('ar-MA', true);
    const msgs: string[] = [];
    r.onState = (s, m) => s === 'error' && m && msgs.push(m);
    await r.start();
    const e = FakeEngine.last;
    for (let i = 0; i < 8; i++) {
      e.error('network');
      e.end();
      vi.advanceTimersByTime(300);
    }
    expect(r.listening).toBe(false);
    expect(msgs).toContain('توقف الاستماع (أخطاء متكررة)');
  });

  it('stops a loop of sessions that end instantly without hearing anything', async () => {
    const r = new Recognizer('ar-MA', true);
    await r.start();
    const e = FakeEngine.last;
    for (let i = 0; i < 10; i++) {
      e.end();
      vi.advanceTimersByTime(300);
    }
    expect(r.listening).toBe(false);
  });

  it('retries when start() is refused with InvalidStateError right after onend', async () => {
    const r = new Recognizer('ar-MA', true);
    const debug: string[] = [];
    r.onDebug = (l) => debug.push(l);
    await r.start();
    const e = FakeEngine.last;
    e.say('x');
    e.end();
    e.throwOnStart = Object.assign(new Error('busy'), { name: 'InvalidStateError' });
    vi.advanceTimersByTime(250);
    expect(e.starts.length).toBe(1);
    expect(debug.some((l) => l.includes('InvalidStateError'))).toBe(true);
    vi.advanceTimersByTime(500);
    expect(e.starts.length).toBe(2);
  });

  it('stop() cancels a pending restart', async () => {
    const r = new Recognizer('ar-MA', true);
    await r.start();
    const e = FakeEngine.last;
    e.say('x');
    e.end();
    r.stop();
    vi.advanceTimersByTime(1000);
    expect(e.starts.length).toBe(1);
  });

  it('reports raw error codes to the debug line', async () => {
    const r = new Recognizer('ar-MA', true);
    const debug: string[] = [];
    r.onDebug = (l) => debug.push(l);
    await r.start();
    FakeEngine.last.error('audio-capture');
    expect(debug).toContain('error: audio-capture');
  });
});

describe('Recognizer on desktop', () => {
  it('feeds the noise-suppressed track and restarts immediately', async () => {
    const r = new Recognizer('ar-MA', false);
    await r.start();
    const e = FakeEngine.last;
    expect(gum).toHaveBeenCalledOnce();
    expect(e.starts[0]).toBeTruthy();
    e.end();
    expect(e.starts.length).toBe(2);
  });

  it('audio-capture on our track: stops the track and releases it before restarting', async () => {
    const r = new Recognizer('ar-MA', false);
    await r.start();
    const e = FakeEngine.last;
    const t = e.starts[0] as ReturnType<typeof track>;
    e.error('audio-capture');
    expect(t.stop).toHaveBeenCalled();
    e.end();
    expect(e.starts.at(-1)).toBeUndefined(); // engine opens the mic itself now
  });

  it('start(track) refused: stops the track, then starts without it', async () => {
    const t = track();
    gum.mockResolvedValueOnce({ getAudioTracks: () => [t] });
    const r = new Recognizer('ar-MA', false);
    const engineStart = FakeEngine.prototype.start;
    let refused = false;
    vi.spyOn(FakeEngine.prototype, 'start').mockImplementation(function (this: FakeEngine, tr?: unknown) {
      if (tr && !refused) {
        refused = true;
        throw new TypeError('track not supported');
      }
      return engineStart.call(this, tr);
    });
    await r.start();
    const e = FakeEngine.last;
    expect(e.starts).toEqual([undefined]);
    expect(t.stop).toHaveBeenCalled();
  });

  it('cancel(): aborts, does not restart, and can start again', async () => {
    const r = new Recognizer('ar-MA', false);
    await r.start();
    const e = FakeEngine.last;
    const abort = vi.spyOn(e, 'abort');
    r.cancel();
    expect(abort).toHaveBeenCalled();
    expect(r.listening).toBe(false);
    expect(e.starts).toHaveLength(1);
    await r.start();
    expect(e.starts).toHaveLength(2);
  });

  it('counts every unplanned end (unchanged guard)', async () => {
    const r = new Recognizer('ar-MA', false);
    await r.start();
    const e = FakeEngine.last;
    for (let i = 0; i < 8; i++) e.end();
    expect(r.listening).toBe(false);
  });
});
