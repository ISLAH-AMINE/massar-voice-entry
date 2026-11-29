/**
 * Transport over Firebase Realtime Database (loaded only when sync is used).
 * Signs in anonymously; the database rules only let signed-in clients read or
 * write inside a room whose (unguessable) id they know.
 */
import { initializeApp, type FirebaseApp } from 'firebase/app';
import { getAuth, signInAnonymously, connectAuthEmulator } from 'firebase/auth';
import {
  getDatabase, ref, set, get, onChildAdded, onChildChanged, onValue, off, goOffline, goOnline, connectDatabaseEmulator,
  type Database,
} from 'firebase/database';
import type { Transport } from './transport';

let app: FirebaseApp | undefined;

export class FirebaseTransport implements Transport {
  private db!: Database;
  private room = '';
  private offset = 0;
  private unsubs: (() => void)[] = [];

  constructor(private config: Record<string, string>, private emulator?: { host: string; dbPort: number; authPort: number }) {}

  async connect(room: string) {
    this.room = room;
    app ??= initializeApp(this.config);
    const auth = getAuth(app);
    this.db = getDatabase(app);
    if (this.emulator && !(auth as any)._emuSet) {
      connectAuthEmulator(auth, `http://${this.emulator.host}:${this.emulator.authPort}`, { disableWarnings: true });
      connectDatabaseEmulator(this.db, this.emulator.host, this.emulator.dbPort);
      (auth as any)._emuSet = true;
    }
    goOnline(this.db); // after an unlink (close) on this page
    if (!auth.currentUser) await signInAnonymously(auth);
    const offRef = ref(this.db, '.info/serverTimeOffset');
    const cb = onValue(offRef, (s) => (this.offset = Number(s.val()) || 0));
    this.unsubs.push(cb);
  }

  now() {
    return Date.now() + this.offset;
  }

  private r(path: string) {
    return ref(this.db, `rooms/${this.room}/${path}`);
  }

  async getOne(path: string) {
    const s = await get(this.r(path));
    return s.exists() ? String(s.val()) : null;
  }

  async put(path: string, value: string) {
    await set(this.r(path), value);
  }

  listen(path: string, onChild: (key: string, value: string) => void, onReady?: () => void) {
    const r = this.r(path);
    const deliver = (s: any) => s.key && onChild(s.key, String(s.val()));
    const a = onChildAdded(r, deliver);
    const c = onChildChanged(r, deliver);
    // value events come after the child events of the same snapshot
    const v = onValue(r, () => onReady?.(), { onlyOnce: true });
    const un = () => {
      a();
      c();
      v();
    };
    this.unsubs.push(un);
    return un;
  }

  onConnection(cb: (online: boolean) => void) {
    this.unsubs.push(onValue(ref(this.db, '.info/connected'), (s) => cb(!!s.val())));
  }

  close() {
    this.unsubs.forEach((u) => u());
    this.unsubs = [];
    if (this.db) {
      off(ref(this.db, `rooms/${this.room}`));
      goOffline(this.db);
    }
  }
}
