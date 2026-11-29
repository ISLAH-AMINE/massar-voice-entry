/**
 * Real-time sync of classes and scores between the user's linked devices.
 *
 * - Each class is identified by an opaque key derived from its identity
 *   (class, subject, students) → the same class on PC and phone match even
 *   with different file names.
 * - A class's .xlsx is uploaded once; a device that doesn't have it downloads it.
 * - Each score cell is synced as its *effective value* (what the table shows)
 *   with a timestamp: last writer wins. The local time of every change is
 *   kept (and saved), so changes made offline are pushed on the next connect,
 *   and older remote values never overwrite newer local ones.
 * - Learned names (aliases) are merged: union, local wins on conflict.
 */
import type { MassarFile } from '../xlsx/massar';
import { Cipher, b64urlDecode, b64urlEncode, type LinkInfo } from './crypto';
import type { Transport } from './transport';

export type Edits = Record<string, number | null>;

export interface SyncClass {
  fileName: string;
  bytes: Uint8Array;
  parsed: MassarFile;
  edits: Edits;
  dirty: boolean;
  /** server-clock ms of the last local/remote change per cell ref */
  times?: Record<string, number>;
  aliases?: Record<string, number>;
  /** opaque sync key (cached) */
  syncKey?: string;
}

export interface SyncHost {
  classes(): SyncClass[];
  /** a class only the other device had: parse + add it; return it (null = refused) */
  addRemoteClass(fileName: string, bytes: Uint8Array): Promise<SyncClass | null>;
  /** something changed from the other device: save + re-render */
  changed(c: SyncClass): void;
  /** classes closed on this device are not downloaded again */
  ignored(key: string): boolean;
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
  const p = parseRef(ref);
  const st = p && c.parsed.students.find((s) => s.row === p.row);
  if (!p || !st || !c.parsed.exams.some((e) => e.col === p.col)) return undefined; // not a score cell
  return st.scores[p.col] ?? null;
}

export function effective(c: SyncClass, ref: string): number | null {
  return ref in c.edits ? c.edits[ref] : (baseline(c, ref) ?? null);
}

/** Set a cell's effective value. false = not a score cell of this class. */
export function applyValue(c: SyncClass, ref: string, v: number | null): boolean {
  const base = baseline(c, ref);
  if (base === undefined) return false;
  if (v === base) delete c.edits[ref];
  else c.edits[ref] = v;
  return true;
}

export class SyncEngine {
  onStatus: (s: SyncStatus, detail?: string) => void = () => {};
  status: SyncStatus = 'connecting';

  private cipher!: Cipher;
  private subscribed = new Map<string, SyncClass>(); // classKey → class
  private seen = new Map<string, Set<string>>(); // classKey → refs present remotely
  private indexKeys = new Set<string>();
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
    for (const c of this.host.classes()) await this.keyOf(c);
    this.transport.listen(
      'index',
      (key) => void this.onIndex(key),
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
    return (c.syncKey ??= await this.cipher.classKey(c.parsed));
  }

  private async onIndex(key: string) {
    this.indexKeys.add(key);
    if (this.subscribed.has(key)) return;
    let c: SyncClass | null | undefined;
    for (const x of this.host.classes()) if ((await this.keyOf(x)) === key) c = x;
    if (!c) {
      if (this.host.ignored(key)) return;
      const enc = await this.transport.getOne(`files/${key}`);
      if (!enc || this.subscribed.has(key)) return;
      try {
        const f = await this.cipher.decrypt<{ fileName: string; xlsx: string }>(enc);
        c = await this.host.addRemoteClass(f.fileName, b64urlDecode(f.xlsx));
      } catch (e) {
        console.warn('sync: could not read a class', e);
        return;
      }
      if (!c) return;
      c.syncKey = key;
    }
    this.subscribe(key, c);
  }

  /** Classes this device has that the room doesn't: upload them. */
  private async uploadMissing() {
    for (const c of this.host.classes()) await this.classAdded(c);
  }

  /** Call when a class is opened on this device. */
  async classAdded(c: SyncClass) {
    if (!this.cipher || !this.indexReady) return; // handled by uploadMissing
    const key = await this.keyOf(c);
    if (!this.indexKeys.has(key)) {
      try {
        await this.transport.put(`files/${key}`, await this.cipher.encrypt({ fileName: c.fileName, xlsx: b64urlEncode(c.bytes) }));
        await this.transport.put(`index/${key}`, await this.cipher.encrypt({ at: this.transport.now() }));
      } catch (e) {
        console.warn('sync: upload failed (will retry on next connect)', e);
        return;
      }
    }
    if (!this.subscribed.has(key)) this.subscribe(key, c);
  }

  private subscribe(key: string, c: SyncClass) {
    this.subscribed.set(key, c);
    this.seen.set(key, new Set());
    let ready = false;
    let queue = Promise.resolve();
    this.transport.listen(
      `cells/${key}`,
      (_k, enc) => {
        queue = queue.then(() => this.onCell(key, c, enc)).catch((e) => console.warn('sync cell', e));
      },
      () => {
        if (ready) return;
        ready = true;
        queue = queue.then(() => this.pushUnseen(key, c));
      },
    );
    this.transport.listen(`aliases/${key}`, (_k, enc) => {
      queue = queue.then(() => this.onAlias(c, enc)).catch(() => undefined);
    });
    void this.pushAliases(c);
  }

  private async onCell(key: string, c: SyncClass, enc: string) {
    const rec = await this.cipher.decrypt<CellRec>(enc);
    this.seen.get(key)!.add(rec.r);
    const local = c.times?.[rec.r] ?? 0;
    if (rec.t > local) {
      c.times = { ...(c.times ?? {}), [rec.r]: rec.t };
      if (effective(c, rec.r) !== rec.v && applyValue(c, rec.r, rec.v)) {
        c.dirty = true;
      }
      this.host.changed(c);
    } else if (rec.t < local && effective(c, rec.r) !== rec.v) {
      await this.pushCell(c, rec.r); // ours is newer (made offline)
    }
  }

  /** After the first load: send local cells the room has never seen. */
  private async pushUnseen(key: string, c: SyncClass) {
    const seen = this.seen.get(key)!;
    const refs = new Set([...Object.keys(c.edits), ...Object.keys(c.times ?? {})]);
    for (const ref of refs) {
      if (seen.has(ref)) continue;
      if (!c.times?.[ref]) c.times = { ...(c.times ?? {}), [ref]: 1 }; // entered before linking: oldest
      await this.pushCell(c, ref);
    }
  }

  private async pushCell(c: SyncClass, ref: string) {
    const key = await this.keyOf(c);
    if (!this.subscribed.has(key) || baseline(c, ref) === undefined) return;
    const rec: CellRec = { r: ref, v: effective(c, ref), t: c.times?.[ref] ?? 1 };
    try {
      await this.transport.put(`cells/${key}/${await this.cipher.cellKey(ref)}`, await this.cipher.encrypt(rec));
      this.seen.get(key)?.add(ref);
    } catch (e) {
      console.warn('sync: write failed (will retry on next connect)', e);
    }
  }

  /** Call after the user changed these cells on this device. */
  localChange(c: SyncClass, refs: string[]) {
    const t = this.transport.now();
    c.times = { ...(c.times ?? {}) };
    for (const r of refs) c.times[r] = Math.max(t, (c.times[r] ?? 0) + 1);
    if (!this.cipher) return; // saved with the class; pushed after connecting
    for (const r of refs) void this.pushCell(c, r);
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
    if (!this.subscribed.has(key)) return;
    for (const [k, row] of Object.entries(c.aliases ?? {})) {
      const id = (await this.cipher.cellKey('alias|' + k)).slice(0, 12);
      await this.transport.put(`aliases/${key}/${id}`, await this.cipher.encrypt({ k, row })).catch(() => undefined);
    }
  }
}
