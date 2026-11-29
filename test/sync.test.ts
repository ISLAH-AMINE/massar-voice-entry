import { describe, it, expect } from 'vitest';
import { SyncEngine, effective, type SyncClass, type SyncHost } from '../src/sync/engine';
import { MemoryHub, MemoryTransport } from '../src/sync/transport';
import { newLink, linkUrl, parseLink, Cipher } from '../src/sync/crypto';
import type { MassarFile, Student } from '../src/xlsx/massar';

const st = (row: number, code: string, name: string, G: number | null = null): Student => ({
  row, id: String(row - 17), code, name, birth: '', scores: { G, I: null },
});
const parsedFile = (className = '1AC-1'): MassarFile => ({
  sheetPath: 's', className, subject: 'Maths',
  exams: [{ col: 'G', absCol: 'H', label: 'الفرض الأول' }, { col: 'I', absCol: 'J', label: 'الفرض الثاني' }],
  students: [st(18, 'A1', 'أحمد'), st(19, 'B2', 'سارة', 12), st(20, 'C3', 'يوسف')],
});
const mkClass = (className = '1AC-1', fileName = className + '.xlsx'): SyncClass => ({
  fileName, bytes: new TextEncoder().encode('xlsx:' + className), parsed: parsedFile(className), edits: {}, dirty: false,
});

/** One simulated device. */
function device(hub: MemoryHub, link = newLink()) {
  const classes: SyncClass[] = [];
  const t = new MemoryTransport(hub);
  let changes = 0;
  const host: SyncHost = {
    classes: () => classes,
    async addRemoteClass(fileName, bytes) {
      const name = new TextDecoder().decode(bytes).replace('xlsx:', '');
      const c = { ...mkClass(name, fileName), bytes };
      classes.push(c);
      return c;
    },
    changed: () => void changes++,
    ignored: () => false,
  };
  const engine = new SyncEngine(link, t, host);
  return {
    classes, engine, transport: t, link,
    get changes() { return changes; },
    /** what the user does in the app: set a cell, then tell the engine */
    set(c: SyncClass, ref: string, v: number | null) {
      c.edits[ref] = v;
      engine.localChange(c, [ref]);
    },
  };
}

const settle = () => new Promise((r) => setTimeout(r, 30));

describe('link', () => {
  it('round-trips through a URL and rejects junk', () => {
    const l = newLink();
    const url = linkUrl('https://x.github.io/app/#old', l);
    expect(url.startsWith('https://x.github.io/app/#link=')).toBe(true);
    expect(parseLink(url)).toEqual(l);
    expect(parseLink('#link=abc.def')).toBeNull();
    expect(parseLink('hello')).toBeNull();
  });
  it('encrypts: ciphertext reveals nothing and needs the key', async () => {
    const a = await Cipher.create(newLink());
    const b = await Cipher.create(newLink());
    const enc = await a.encrypt({ name: 'سارة', v: 12 });
    expect(enc).not.toContain('12');
    expect(await a.decrypt(enc)).toEqual({ name: 'سارة', v: 12 });
    await expect(b.decrypt(enc)).rejects.toBeTruthy();
    expect(await a.classKey(parsedFile())).toBe(await a.classKey(parsedFile()));
    expect(await a.classKey(parsedFile())).not.toBe(await b.classKey(parsedFile()));
  });
});

describe('SyncEngine (PC ⇄ phone)', () => {
  it('the phone receives the classes and scores the PC already has', async () => {
    const hub = new MemoryHub();
    const pc = device(hub);
    const c = mkClass();
    c.edits = { I18: 15.5 }; // entered before linking
    pc.classes.push(c);
    await pc.engine.start();
    await settle();

    const phone = device(hub, pc.link);
    await phone.engine.start();
    await settle();
    expect(phone.classes).toHaveLength(1);
    expect(phone.classes[0].fileName).toBe('1AC-1.xlsx');
    expect(effective(phone.classes[0], 'I18')).toBe(15.5);
    // nothing readable in the database
    expect(JSON.stringify([...hub.data])).not.toMatch(/1AC|15\.5|أحمد/);
  });

  it('scores entered on either side appear on the other in real time', async () => {
    const hub = new MemoryHub();
    const pc = device(hub);
    pc.classes.push(mkClass());
    await pc.engine.start();
    const phone = device(hub, pc.link);
    await phone.engine.start();
    await settle();
    const [pcC] = pc.classes;
    const [phC] = phone.classes;

    phone.set(phC, 'I19', 9.25);
    await settle();
    expect(effective(pcC, 'I19')).toBe(9.25);
    expect(pcC.dirty).toBe(true); // PC shows unsaved → 💾

    pc.set(pcC, 'I19', 10);
    await settle();
    expect(effective(phC, 'I19')).toBe(10);

    // undo back to the file's value is synced too
    delete phC.edits.G19; // G19 = 12 in the file
    phone.set(phC, 'G19', 14);
    await settle();
    expect(effective(pcC, 'G19')).toBe(14);
    delete phC.edits.G19;
    phone.engine.localChange(phC, ['G19']);
    await settle();
    expect(effective(pcC, 'G19')).toBe(12);
    expect('G19' in pcC.edits).toBe(false);
  });

  it('same class with different file names is matched, not duplicated', async () => {
    const hub = new MemoryHub();
    const pc = device(hub);
    pc.classes.push(mkClass('1AC-1', 'export_notesCC_1AC-1.xlsx'));
    await pc.engine.start();
    const phone = device(hub, pc.link);
    phone.classes.push(mkClass('1AC-1', 'export_notesCC_1AC-1 (1).xlsx'));
    await phone.engine.start();
    await settle();
    expect(phone.classes).toHaveLength(1);
    expect(pc.classes).toHaveLength(1);
  });

  it('changes made offline are sent on reconnect; newer wins', async () => {
    const hub = new MemoryHub();
    const pc = device(hub);
    pc.classes.push(mkClass());
    await pc.engine.start();
    await settle();

    // phone was linked earlier, has the class, enters scores with no internet
    const phone = device(hub, pc.link);
    const phC = mkClass();
    phone.classes.push(phC);
    phC.edits.I20 = 7;
    phone.engine.localChange(phC, ['I20']); // not started yet = offline: time kept
    await new Promise((r) => setTimeout(r, 5));
    pc.set(pc.classes[0], 'I18', 11); // PC entered something meanwhile
    await settle();

    await phone.engine.start(); // back online
    await settle();
    expect(effective(pc.classes[0], 'I20')).toBe(7);
    expect(effective(phC, 'I18')).toBe(11);
  });

  it('an older remote value does not overwrite a newer local one', async () => {
    const hub = new MemoryHub();
    const pc = device(hub);
    pc.classes.push(mkClass());
    pc.set(pc.classes[0], 'I18', 8); // old
    await pc.engine.start();
    await settle();
    const phone = device(hub, pc.link);
    const phC = mkClass();
    phone.classes.push(phC);
    await new Promise((r) => setTimeout(r, 5));
    phC.edits.I18 = 13;
    phone.engine.localChange(phC, ['I18']); // newer, made before connecting
    await phone.engine.start();
    await settle();
    expect(effective(phC, 'I18')).toBe(13);
    expect(effective(pc.classes[0], 'I18')).toBe(13);
  });

  it('learned names are shared', async () => {
    const hub = new MemoryHub();
    const pc = device(hub);
    const c = mkClass();
    c.aliases = { حمدة: 18 };
    pc.classes.push(c);
    await pc.engine.start();
    const phone = device(hub, pc.link);
    await phone.engine.start();
    await settle();
    expect(phone.classes[0].aliases).toEqual({ حمدة: 18 });
  });

  it('another link (room/key) sees nothing', async () => {
    const hub = new MemoryHub();
    const pc = device(hub);
    pc.classes.push(mkClass());
    await pc.engine.start();
    const stranger = device(hub); // different link
    await stranger.engine.start();
    await settle();
    expect(stranger.classes).toHaveLength(0);
  });
});
