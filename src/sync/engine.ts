/**
 * Real-time sync of classes and scores between the user's linked devices.
 *
 * - Each class is identified by an opaque key derived from its identity
 *   (class, subject, students) → the same class on PC and phone match even
 *   with different file names.
 * - A class's .xlsx is uploaded once; a device that doesn't have it downloads it.
 * - Each score cell is synced as its *effective value* (what the table shows)
 *   with a timestamp: last writer wins. The local time of every change is
 *   kept (and saved, linked or not), so changes made offline are pushed on the
 *   next connect, and older remote values never overwrite newer local ones.
 * - The first time a class meets a room, everything is compared, including the
 *   scores inside the two Excel files; the user settles real disagreements
 *   (see merge()).
 * - Learned names (aliases) are merged: union, local wins on conflict.
 */
import type { MassarFile } from '../xlsx/massar';
import { Cipher, b64urlDecode, b64urlEncode, type LinkInfo } from './crypto';
import type { Transport } from './transport';

export type Edits = Record<string, number | null>;

/** The «class is done» mark (dashboard) travels like a score cell, with this name instead of a cell ref. */
export const DONE = '@done';

export interface SyncClass {
  fileName: string;
  bytes: Uint8Array;
  parsed: MassarFile;
  edits: Edits;
  dirty: boolean;
  /** server-clock ms of the last local/remote change per cell ref */
  times?: Record<string, number>;
  aliases?: Record<string, number>;
  /** the teacher is satisfied with this class's scores */
  done?: boolean;
}

/** The two devices have a different score for the same cell and nothing says which is right. */
export interface Conflict {
  ref: string;
  mine: number | null;
  theirs: number | null;
  /** when each was entered (ms); 0 = unknown */
  mineAt: number;
  theirsAt: number;
}
export type Pick = 'mine' | 'theirs';

export interface SyncHost {
  classes(): SyncClass[];
  /** a class only the other device had: parse + add it; return it (null = refused) */
  addRemoteClass(fileName: string, bytes: Uint8Array): Promise<SyncClass | null>;
  /** something changed from the other device: save + re-render */
  changed(c: SyncClass): void;
  /** classes closed on this device are not downloaded again */
  ignored(key: string): boolean;
  parse(bytes: Uint8Array): Promise<MassarFile>;
  /** ask the user which scores to keep (one answer per conflict); null = not decided */
  resolve(c: SyncClass, conflicts: Conflict[]): Promise<Pick[] | null>;
  /** has this class been fully compared with this link's room already? */
  merged(key: string): boolean;
  setMerged(key: string): void;
}

export type SyncStatus = 'connecting' | 'online' | 'offline' | 'error';

interface CellRec {
  r: string; // "I18"
  v: number | null; // effective value
  t: number; // ms
}

const parseRef = (ref: string) => {
  const m = /^([A-Z]+)(\d+)$/.exec(ref);
  return m ? { col: m[1], row: Number(m[2]) } : null;
};

export function baseline(c: SyncClass, ref: string): number | null | undefined {
  if (ref === DONE) return 0;
  const p = parseRef(ref);
  const st = p && c.parsed.students.find((s) => s.row === p.row);
  if (!p || !st || !c.parsed.exams.some((e) => e.col === p.col)) return undefined; // not a score cell
  return st.scores[p.col] ?? null;
}

export function effective(c: SyncClass, ref: string): number | null {
  if (ref === DONE) return c.done ? 1 : 0;
  return ref in c.edits ? c.edits[ref] : (baseline(c, ref) ?? null);
}

/** Set a cell's effective value. false = not a score cell of this class. */
export function applyValue(c: SyncClass, ref: string, v: number | null): boolean {
  if (ref === DONE) {
    c.done = v === 1;
    return true;
  }
  const base = baseline(c, ref);
  if (base === undefined) return false;
  if (v === base) delete c.edits[ref];
  else c.edits[ref] = v;
  return true;
}

/**
 * When this cell last changed here (0 = never). A time kept for the «done» mark without the mark
 * itself comes from an older version of the app, which could not store it: it doesn't count.
 */
function timeOf(c: SyncClass, ref: string): number {
  if (ref === DONE && c.done === undefined) return 0;
  return c.times?.[ref] ?? (ref in c.edits ? 1 : 0);
}

/** Remember when these cells changed. Used linked or not: the times decide which score is newer. */
export function stampTimes(c: SyncClass, refs: string[], now: number) {
  c.times = { ...(c.times ?? {}) };
  for (const r of refs) c.times[r] = Math.max(now, (c.times[r] ?? 0) + 1);
}

/** One class being kept in sync. */
interface Sub {
  c: SyncClass;
  recs: Map<string, CellRec>; // what the room holds
  merged: boolean; // the first comparison is done: from now on, records are live changes
  queue: Promise<void>;
  unsubs: (() => void)[];
}

export class SyncEngine {
  onStatus: (s: SyncStatus, detail?: string) => void = () => {};
  status: SyncStatus = 'connecting';

  private cipher!: Cipher;
  private subs = new Map<string, Sub>(); // classKey → class
  /** Keys depend on the link, so they live and die with this engine (never on the class). */
  private keys = new WeakMap<MassarFile, string>();
  private indexKeys = new Set<string>();
  private indexQueue = Promise.resolve();
  private indexReady = false;
  private stopped = false;

  constructor(private link: LinkInfo, private transport: Transport, private host: SyncHost) {}

  get room() {
    return this.link.room;
  }

  async start() {
    this.setStatus('connecting');
    try {
      this.cipher = await Cipher.create(this.link);
      await this.transport.connect(this.link.room);
    } catch (e: any) {
      this.setStatus('error', e?.message ?? String(e));
      throw e;
    }
    this.transport.onConnection((on) => this.setStatus(on ? 'online' : 'offline'));
    this.transport.listen(
      'index',
      (key) => {
        this.indexKeys.add(key);
        // one at a time: the same class must not be added twice
        this.indexQueue = this.indexQueue.then(() => this.onIndex(key)).catch((e) => console.warn('sync: could not read a class', e));
      },
      () => {
        this.indexReady = true;
        void this.uploadMissing();
      },
    );
  }

  stop() {
    this.stopped = true;
    this.transport.close();
  }

  private setStatus(s: SyncStatus, detail?: string) {
    if (this.stopped) return;
    this.status = s;
    this.onStatus(s, detail);
  }

  async keyOf(c: SyncClass): Promise<string> {
    const p = c.parsed;
    let key = this.keys.get(p);
    if (!key) this.keys.set(p, (key = await (this.cipher ?? (await Cipher.create(this.link))).classKey(p)));
    return key;
  }

  private async onIndex(key: string) {
    if (this.stopped || this.subs.has(key)) return;
    for (const x of this.host.classes()) if ((await this.keyOf(x)) === key) return this.subscribe(key, x);
    if (this.host.ignored(key)) return;
    const f = await this.roomFile(key);
    if (!f || this.stopped || this.subs.has(key)) return;
    const c = await this.host.addRemoteClass(f.fileName, f.bytes);
    // (an old version could store a class under another link's key: use the right one)
    if (c) await this.classAdded(c);
  }

  private async roomFile(key: string): Promise<{ fileName: string; bytes: Uint8Array } | null> {
    const enc = await this.transport.getOne(`files/${key}`);
    if (!enc) return null;
    const f = await this.cipher.decrypt<{ fileName: string; xlsx: string }>(enc);
    return { fileName: f.fileName, bytes: b64urlDecode(f.xlsx) };
  }

  /** Classes this device has that the room doesn't: upload them. */
  private async uploadMissing() {
    for (const c of this.host.classes()) await this.classAdded(c);
  }

  /** Call when a class is opened on this device. */
  async classAdded(c: SyncClass) {
    if (!this.cipher || !this.indexReady) return; // handled by uploadMissing
    const key = await this.keyOf(c);
    let ours = false;
    if (!this.indexKeys.has(key)) {
      try {
        await this.transport.put(`files/${key}`, await this.cipher.encrypt({ fileName: c.fileName, xlsx: b64urlEncode(c.bytes) }));
        ours = true; // before the index write: its echo comes back at once
        this.subscribe(key, c, true);
        await this.transport.put(`index/${key}`, await this.cipher.encrypt({ at: this.transport.now() }));
      } catch (e) {
        console.warn('sync: upload failed (will retry on next connect)', e);
        if (!ours) return;
      }
    }
    this.subscribe(key, c);
  }

  /** The class was closed (or replaced by another file) on this device: stop following it. */
  forget(c: SyncClass) {
    for (const [key, s] of this.subs)
      if (s.c === c) {
        s.unsubs.forEach((u) => u());
        this.subs.delete(key);
      }
  }

  /** The class was reopened from another copy of its file: compare it with the room again. */
  async recheck(c: SyncClass) {
    if (!this.cipher) return;
    const key = await this.keyOf(c);
    const s = this.subs.get(key);
    if (!s || !s.merged) return;
    s.queue = s.queue.then(() => this.merge(key, s, true, false)).catch((e) => console.warn('sync merge', e));
  }

  private subscribe(key: string, c: SyncClass, uploaded = false) {
    if (this.stopped || this.subs.has(key)) return;
    const s: Sub = { c, recs: new Map(), merged: false, queue: Promise.resolve(), unsubs: [] };
    this.subs.set(key, s);
    const alive = () => !this.stopped && this.subs.get(key) === s;
    let ready = false;
    s.unsubs.push(
      this.transport.listen(
        `cells/${key}`,
        (_k, enc) => {
          s.queue = s.queue
            .then(async () => {
              const rec = await this.cipher.decrypt<CellRec>(enc);
              if (!alive()) return;
              s.recs.set(rec.r, rec);
              if (s.merged) await this.onCell(key, s, rec);
            })
            .catch((e) => console.warn('sync cell', e));
        },
        () => {
          if (ready) return;
          ready = true;
          s.queue = s.queue
            .then(() => (alive() ? this.merge(key, s, !this.host.merged(key), uploaded) : undefined))
            .catch((e) => console.warn('sync merge', e))
            .then(() => void (s.merged = true));
        },
      ),
      this.transport.listen(`aliases/${key}`, (_k, enc) => {
        s.queue = s.queue.then(() => this.onAlias(c, enc)).catch(() => undefined);
      }),
    );
    void this.pushAliases(c);
  }

  /**
   * Compare the class with the room once, when it is opened.
   *
   * `full` (first time with this link, or the file was replaced): every cell counts, including
   * scores that are only inside the Excel files. How sure we are of a score:
   *   0 = only in the file · 1 = entered, time unknown · more = time it was entered
   * An empty cell never wins over a score unless it was cleared on purpose at a known time, an
   * entered score wins over one that is only in a file, and real disagreements go to the user.
   * Later (same link, offline work): the newest wins.
   */
  private async merge(key: string, s: Sub, full: boolean, uploaded: boolean) {
    const { c, recs } = s;
    let roomFile: MassarFile | null = null;
    let sawFile = true;
    if (full && !uploaded) {
      try {
        const f = await this.roomFile(key);
        roomFile = f && (await this.host.parse(f.bytes));
      } catch (e) {
        console.warn('sync: could not read the other file (compared again next time)', e);
      }
      sawFile = !!roomFile;
      if (this.stopped || this.subs.get(key) !== s) return;
    }
    const inRoomFile = (ref: string) => (roomFile ? baseline({ ...c, parsed: roomFile }, ref) ?? null : baseline(c, ref) ?? null);
    const refs = new Set([...recs.keys(), ...Object.keys(c.edits), ...Object.keys(c.times ?? {})]);
    if (full) for (const st of c.parsed.students) for (const e of c.parsed.exams) refs.add(e.col + st.row);

    const push: string[] = [];
    const conflicts: Conflict[] = [];
    let changed = false;
    const setTime = (ref: string, t: number) => (c.times = { ...(c.times ?? {}), [ref]: t });
    const take = (ref: string, v: number | null, t: number) => {
      setTime(ref, Math.max(t, 1));
      if (!applyValue(c, ref, v)) return;
      changed = true;
      if (ref !== DONE) c.dirty = true; // the mark is not part of the Excel file
    };
    const keep = (ref: string, t: number) => {
      setTime(ref, t);
      push.push(ref);
    };

    for (const ref of refs) {
      if (baseline(c, ref) === undefined) continue; // not a score cell here
      const rec = recs.get(ref);
      const mine = effective(c, ref);
      const mt = timeOf(c, ref);
      if (ref === DONE && !mt && !rec) continue; // never marked anywhere
      if (!rec && !full) {
        keep(ref, Math.max(mt, 1)); // entered here, the room has never seen it
        continue;
      }
      const theirs = rec ? rec.v : inRoomFile(ref);
      const tt = rec ? rec.t : 0;
      if (mine === theirs) {
        if (tt > mt) setTime(ref, tt);
        continue;
      }
      if (ref === DONE) {
        if (mt >= tt) keep(ref, mt); // never a question: the last tap wins
        else take(ref, theirs, tt);
        continue;
      }
      const rank = (t: number) => Math.min(t, 2);
      if (mine === null && mt <= 1) take(ref, theirs, tt);
      else if (theirs === null && tt <= 1) keep(ref, Math.max(mt, tt + 1));
      else if (rank(mt) !== rank(tt) && (mt === 0 || tt === 0)) {
        if (mt > tt) keep(ref, mt);
        else take(ref, theirs, tt);
      } else if (!full && mt > 1 && tt > 1 && mt !== tt) {
        if (mt > tt) keep(ref, mt);
        else take(ref, theirs, tt);
      } else conflicts.push({ ref, mine, theirs, mineAt: mt > 1 ? mt : 0, theirsAt: tt > 1 ? tt : 0 });
    }
    if (changed || push.length) this.host.changed(c);
    await Promise.all(push.map((r) => this.pushCell(key, s, r)));

    let settled = true;
    if (conflicts.length) {
      const picks = await this.host.resolve(c, conflicts);
      if (this.stopped || this.subs.get(key) !== s) return;
      if (!picks) settled = false; // closed without choosing: nothing is touched, asked again next time
      else {
        const pushed: string[] = [];
        conflicts.forEach((x, i) => {
          if (effective(c, x.ref) !== x.mine) return; // changed meanwhile
          const tt = recs.get(x.ref)?.t ?? 0;
          if (picks[i] === 'theirs') take(x.ref, x.theirs, tt);
          else {
            setTime(x.ref, Math.max(this.transport.now(), tt + 1));
            pushed.push(x.ref);
          }
        });
        this.host.changed(c);
        await Promise.all(pushed.map((r) => this.pushCell(key, s, r)));
      }
    }
    if (settled && sawFile) this.host.setMerged(key);
  }

  /** A score changed on another device while we are connected. */
  private async onCell(key: string, s: Sub, rec: CellRec) {
    const { c } = s;
    const local = rec.r === DONE ? timeOf(c, DONE) : c.times?.[rec.r] ?? 0;
    if (rec.t > local) {
      c.times = { ...(c.times ?? {}), [rec.r]: rec.t };
      if (effective(c, rec.r) !== rec.v && applyValue(c, rec.r, rec.v) && rec.r !== DONE) c.dirty = true;
      this.host.changed(c);
    } else if (rec.t < local && effective(c, rec.r) !== rec.v) {
      await this.pushCell(key, s, rec.r); // ours is newer (made offline)
    }
  }

  private async pushCell(key: string, s: Sub, ref: string) {
    const { c } = s;
    if (baseline(c, ref) === undefined) return;
    const rec: CellRec = { r: ref, v: effective(c, ref), t: c.times?.[ref] ?? 1 };
    try {
      await this.transport.put(`cells/${key}/${await this.cipher.cellKey(ref)}`, await this.cipher.encrypt(rec));
    } catch (e) {
      console.warn('sync: write failed (will retry on next connect)', e);
    }
  }

  /** Call after the user changed these cells on this device. */
  localChange(c: SyncClass, refs: string[]) {
    stampTimes(c, refs, this.transport.now());
    // not connected yet: saved with the class, sent by the first comparison
    for (const [key, s] of this.subs) if (s.c === c) for (const r of refs) void this.pushCell(key, s, r);
  }

  private async onAlias(c: SyncClass, enc: string) {
    const a = await this.cipher.decrypt<{ k: string; row: number }>(enc);
    if (c.aliases?.[a.k] !== undefined) return;
    if (!c.parsed.students.some((s) => s.row === a.row)) return;
    c.aliases = { ...(c.aliases ?? {}), [a.k]: a.row };
    this.host.changed(c);
  }

  /** Call after a name was learned on this device (also sends older ones). */
  async pushAliases(c: SyncClass) {
    if (!this.cipher) return;
    const key = await this.keyOf(c);
    if (!this.subs.has(key)) return;
    for (const [k, row] of Object.entries(c.aliases ?? {})) {
      const id = (await this.cipher.cellKey('alias|' + k)).slice(0, 12);
      await this.transport.put(`aliases/${key}/${id}`, await this.cipher.encrypt({ k, row })).catch(() => undefined);
    }
  }
}
