/**
 * Where encrypted sync data lives. Paths are relative to the room:
 *   index/<classKey>          → small record: the class exists
 *   files/<classKey>          → the original .xlsx (encrypted)
 *   cells/<classKey>/<cellKey> → one score cell (encrypted {r, v, t})
 *   aliases/<classKey>/<k>    → one learned name (encrypted)
 * Values are always opaque strings (ciphertext).
 */
export interface Transport {
  connect(room: string): Promise<void>;
  /** Milliseconds, corrected to the server clock when available. */
  now(): number;
  getOne(path: string): Promise<string | null>;
  put(path: string, value: string): Promise<void>;
  /**
   * Children of `path` as they are added or changed. `onReady` fires once,
   * after every child that existed at subscribe time has been delivered.
   */
  listen(path: string, onChild: (key: string, value: string) => void, onReady?: () => void): () => void;
  onConnection(cb: (online: boolean) => void): void;
  close(): void;
}

/** In-memory database shared by several MemoryTransports (tests, dev). */
export class MemoryHub {
  data = new Map<string, Map<string, string>>(); // parent path → children
  private subs = new Set<{ path: string; cb: (k: string, v: string) => void }>();

  write(path: string, value: string) {
    const i = path.lastIndexOf('/');
    const parent = path.slice(0, i);
    const key = path.slice(i + 1);
    if (!this.data.has(parent)) this.data.set(parent, new Map());
    this.data.get(parent)!.set(key, value);
    for (const s of [...this.subs]) if (s.path === parent) s.cb(key, value);
  }
  read(path: string): string | null {
    const i = path.lastIndexOf('/');
    return this.data.get(path.slice(0, i))?.get(path.slice(i + 1)) ?? null;
  }
  subscribe(path: string, cb: (k: string, v: string) => void) {
    const s = { path, cb };
    this.subs.add(s);
    return () => this.subs.delete(s);
  }
}

export class MemoryTransport implements Transport {
  private room = '';
  private unsubs: (() => void)[] = [];
  /** set to false to simulate being offline: writes fail, nothing is delivered */
  online = true;
  clockOffset = 0;

  constructor(private hub: MemoryHub) {}

  async connect(room: string) {
    this.room = room;
  }
  now() {
    return Date.now() + this.clockOffset;
  }
  private p(path: string) {
    return `rooms/${this.room}/${path}`;
  }
  async getOne(path: string) {
    return this.hub.read(this.p(path));
  }
  async put(path: string, value: string) {
    if (!this.online) throw new Error('offline');
    this.hub.write(this.p(path), value);
  }
  listen(path: string, onChild: (key: string, value: string) => void, onReady?: () => void) {
    const full = this.p(path);
    for (const [k, v] of this.hub.data.get(full) ?? []) onChild(k, v);
    onReady?.();
    const un = this.hub.subscribe(full, (k, v) => this.online && onChild(k, v));
    this.unsubs.push(un);
    return un;
  }
  onConnection(cb: (online: boolean) => void) {
    cb(this.online);
  }
  close() {
    this.unsubs.forEach((u) => u());
  }
}
