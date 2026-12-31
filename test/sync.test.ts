import { describe, it, expect } from 'vitest';
import { SyncEngine, effective, stampTimes, DONE, type SyncClass, type SyncHost, type Conflict, type Pick } from '../src/sync/engine';
import { conflictsHtml, defaultPicks } from '../src/sync/conflictView';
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

/** A class whose Excel file already holds these scores. */
const mkFile = (scores: Record<string, number>, className = '1AC-1'): SyncClass => {
  const c = mkClass(className);
  c.bytes = new TextEncoder().encode(`xlsx:${className}|${JSON.stringify(scores)}`);
  c.parsed = readFile(c.bytes);
  return c;
};
const readFile = (bytes: Uint8Array): MassarFile => {
  const [name, json] = new TextDecoder().decode(bytes).replace('xlsx:', '').split('|');
  const p = parsedFile(name);
  for (const [ref, v] of Object.entries(JSON.parse(json ?? '{}'))) p.students.find((s) => s.row === +ref.slice(1))!.scores[ref[0]] = v as number;
  return p;
};

/** One simulated device. */
function device(hub: MemoryHub, link = newLink()) {
  const classes: SyncClass[] = [];
  const t = new MemoryTransport(hub);
  let changes = 0;
  const merged = new Set<string>();
  const asked: Conflict[][] = [];
  const ui = { answer: (list: Conflict[]): Pick[] | null => list.map(() => 'mine') };
  const host: SyncHost = {
    classes: () => classes,
    async addRemoteClass(fileName, bytes) {
      const parsed = readFile(bytes);
      const same = classes.find((x) => x.parsed.className === parsed.className);
      if (same) return same;
      const c = { ...mkClass(parsed.className, fileName), bytes, parsed };
      classes.push(c);
      return c;
    },
    changed: () => void changes++,
    ignored: () => false,
    parse: async (bytes) => readFile(bytes),
    resolve: async (_c, list) => (asked.push(list), ui.answer(list)),
    merged: (k) => merged.has(k),
    setMerged: (k) => void merged.add(k),
  };
  const engine = new SyncEngine(link, t, host);
  return {
    classes, engine, transport: t, link, host, merged, asked, ui,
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

  describe('first comparison (a device joins, or was wiped)', () => {
    async function join(pcClass: SyncClass, phClass: SyncClass, answer?: (l: Conflict[]) => Pick[] | null) {
      const hub = new MemoryHub();
      const pc = device(hub);
      pc.classes.push(pcClass);
      await pc.engine.start();
      await settle();
      const phone = device(hub, pc.link);
      if (answer) phone.ui.answer = answer;
      phone.classes.push(phClass);
      await phone.engine.start();
      await settle();
      return { hub, pc, phone, both: (ref: string) => [effective(pcClass, ref), effective(phClass, ref)] };
    }
    const entered = (c: SyncClass, edits: Record<string, number | null>, at?: number) => {
      Object.assign(c.edits, edits);
      if (at) stampTimes(c, Object.keys(edits), at);
      return c;
    };

    it('cleared PC with the old Excel file: gets everything the phone has, no question', async () => {
      const r = await join(mkFile({}), entered(mkFile({}), { I18: 15, I19: 14, I20: 9 }));
      expect([r.both('I18'), r.both('I19'), r.both('I20')]).toEqual([[15, 15], [14, 14], [9, 9]]);
      expect(r.phone.asked).toEqual([]);
    });
    it('scores that are only inside the phone file are sent too', async () => {
      const r = await join(mkFile({}), mkFile({ I18: 15, I20: 8 }));
      expect([r.both('I18'), r.both('I20')]).toEqual([[15, 15], [8, 8]]);
      expect(r.phone.asked).toEqual([]);
    });
    it('and scores only inside the PC file reach the phone', async () => {
      const r = await join(mkFile({ I18: 11 }), mkFile({}));
      expect(r.both('I18')).toEqual([11, 11]);
    });
    it('a score typed on the phone wins over one that is only in the PC file', async () => {
      const r = await join(mkFile({ I18: 3 }), entered(mkFile({ I18: 3 }), { I18: 15 }, 5000));
      expect(r.both('I18')).toEqual([15, 15]);
      expect(r.phone.asked).toEqual([]);
    });
    it('typed while not linked, against an older timed score: asks, never overwrites', async () => {
      const r = await join(entered(mkFile({}), { I18: 1 }, 5000), entered(mkFile({}), { I18: 15 }));
      expect(r.phone.asked).toEqual([[{ ref: 'I18', mine: 15, theirs: 1, mineAt: 0, theirsAt: 5000 }]]);
      expect(r.both('I18')).toEqual([15, 15]); // kept «this device»
    });
    it('same time, different scores: asks; «the other device» is applied here', async () => {
      const r = await join(entered(mkFile({}), { I18: 1 }, 5000), entered(mkFile({}), { I18: 15 }, 5000), (l) => l.map(() => 'theirs'));
      expect(r.phone.asked).toHaveLength(1);
      expect(r.both('I18')).toEqual([1, 1]);
    });
    it('different scores inside the two files: asks', async () => {
      const r = await join(mkFile({ I18: 10 }), mkFile({ I18: 12 }));
      expect(r.phone.asked[0]).toMatchObject([{ ref: 'I18', mine: 12, theirs: 10 }]);
      expect(r.both('I18')).toEqual([12, 12]);
    });
    it('closing the question changes nothing, live sync goes on, and it is asked again', async () => {
      const r = await join(mkFile({ I18: 10 }), mkFile({ I18: 12 }), () => null);
      expect(r.both('I18')).toEqual([10, 12]);
      expect(r.phone.merged.size).toBe(0);
      r.phone.set(r.phone.classes[0], 'I20', 7);
      await settle();
      expect(r.both('I20')).toEqual([7, 7]);
      r.phone.engine.stop();
      const again = new SyncEngine(r.pc.link, new MemoryTransport(r.hub), r.phone.host);
      await again.start();
      await settle();
      expect(r.phone.asked).toHaveLength(2);
    });
    it('asked once: after an answer, reconnecting is silent', async () => {
      const r = await join(mkFile({ I18: 10 }), mkFile({ I18: 12 }));
      r.phone.engine.stop();
      const again = new SyncEngine(r.pc.link, new MemoryTransport(r.hub), r.phone.host);
      await again.start();
      await settle();
      expect(r.phone.asked).toHaveLength(1);
      expect(r.both('I18')).toEqual([12, 12]);
    });
    it('a score changed while the question is open is not overwritten by the answer', async () => {
      const phClass = mkFile({ I18: 12 });
      const r = await join(mkFile({ I18: 10 }), phClass, () => {
        phClass.edits.I18 = 13;
        return ['theirs'];
      });
      expect(effective(r.phone.classes[0], 'I18')).toBe(13);
    });
    it('a score cleared on purpose stays cleared', async () => {
      const r = await join(mkFile({ I18: 10 }), entered(mkFile({ I18: 10 }), { I18: null }, 5000));
      expect(r.both('I18')).toEqual([null, null]);
    });
    it('switching to a new link does not carry the old link’s class key', async () => {
      const hub = new MemoryHub();
      const phClass = entered(mkFile({}), { I18: 15 });
      const phone = device(hub);
      phone.classes.push(phClass);
      await phone.engine.start();
      await settle();
      phone.engine.stop();
      const pc = device(hub);
      const pcClass = mkFile({});
      pc.classes.push(pcClass);
      await pc.engine.start();
      const phone2 = device(hub, pc.link);
      phone2.classes.push(phClass);
      await phone2.engine.start();
      await settle();
      expect(effective(pcClass, 'I18')).toBe(15);
      expect(hub.data.get(`rooms/${pc.link.room}/index`)!.size).toBe(1);
    });
    it('reopening from an older file: compared again, nothing is lost', async () => {
      const r = await join(entered(mkFile({}), { I18: 15 }), entered(mkFile({}), { I20: 6 }));
      const pcClass = r.pc.classes[0];
      Object.assign(pcClass, { ...mkFile({ G20: 17 }), edits: {}, times: {} });
      await r.pc.engine.recheck(pcClass);
      await settle();
      expect([r.both('I18'), r.both('I20'), r.both('G20')]).toEqual([[15, 15], [6, 6], [17, 17]]);
    });
    it('a class closed here is no longer changed', async () => {
      const r = await join(mkFile({}), mkFile({}));
      const [pcClass] = r.pc.classes.splice(0);
      r.pc.engine.forget(pcClass);
      r.phone.set(r.phone.classes[0], 'I18', 9);
      await settle();
      expect(effective(pcClass, 'I18')).toBeNull();
    });
  });

  it('the question suggests the newer score only when both times are known', () => {
    const list: Conflict[] = [
      { ref: 'I18', mine: 15, theirs: 1, mineAt: 9000, theirsAt: 5000 },
      { ref: 'I19', mine: 15, theirs: null, mineAt: 0, theirsAt: 5000 },
    ];
    expect(defaultPicks(list)).toEqual(['mine', null]);
    const p = parsedFile();
    p.students[0].name = '<b>x';
    const html = conflictsHtml(p, list, defaultPicks(list));
    expect(html).toContain('&lt;b&gt;x');
    expect(html).toContain('فارغة');
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
  });

  it('the «done» mark syncs like a score, last tap wins, never a question nor an unsaved file', async () => {
    const hub = new MemoryHub();
    const pc = device(hub);
    const a = mkFile({});
    a.done = true;
    stampTimes(a, [DONE], 5000);
    pc.classes.push(a);
    await pc.engine.start();
    await settle();
    const phone = device(hub, pc.link);
    const b = mkFile({});
    b.done = false;
    stampTimes(b, [DONE], 4000); // older tap
    phone.classes.push(b);
    await phone.engine.start();
    await settle();
    expect([a.done, b.done]).toEqual([true, true]);
    expect([a.dirty, b.dirty, phone.asked.length]).toEqual([false, false, 0]);
    expect(b.edits).toEqual({});
    b.done = false;
    phone.engine.localChange(b, [DONE]);
    await settle();
    expect([a.done, a.dirty]).toEqual([false, false]);
  });

  it('a device that got the mark while still on the old version (time kept, mark not) takes it after its update', async () => {
    const hub = new MemoryHub();
    const pc = device(hub);
    const a = mkFile({});
    a.done = true;
    stampTimes(a, [DONE], 5000);
    pc.classes.push(a);
    await pc.engine.start();
    await settle();
    const phone = device(hub, pc.link);
    const b = mkFile({});
    b.times = { [DONE]: 5000 }; // what the old version left behind
    phone.classes.push(b);
    await phone.engine.start();
    await settle();
    expect([a.done, b.done]).toEqual([true, true]);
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
