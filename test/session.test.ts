import { describe, it, expect } from 'vitest';
import { packSession, unpackSession, mergeEdits, pruneEdits, sameClass, isSessionFileName, sessionFileName } from '../src/session';
import type { MassarFile, Student } from '../src/xlsx/massar';

const st = (row: number, code: string, name: string, G: number | null = null): Student => ({
  row, id: String(row - 17), code, name, birth: '', scores: { G, I: null },
});
const file = (students: Student[], className = '1AC-1'): MassarFile => ({
  sheetPath: 'xl/worksheets/sheet1.xml',
  className,
  subject: 'Maths',
  exams: [{ col: 'G', absCol: 'H', label: 'الفرض الأول' }, { col: 'I', absCol: 'J', label: 'الفرض الثاني' }],
  students,
});
const roster = () => [st(18, 'A1', 'أحمد'), st(19, 'B2', 'سارة', 12), st(20, 'C3', 'يوسف')];

describe('session file', () => {
  it('round-trips bytes, edits and aliases', () => {
    const bytes = new Uint8Array(70_000).map((_, i) => (i * 31) % 256); // > one base64 chunk
    const text = packSession([{ fileName: 'export_notesCC_x.xlsx', bytes, edits: { G18: 15.5, I19: null }, aliases: { حمدة: 18 } }]);
    const { classes } = unpackSession(text);
    expect(classes).toHaveLength(1);
    expect(classes[0].fileName).toBe('export_notesCC_x.xlsx');
    expect(Array.from(classes[0].bytes)).toEqual(Array.from(bytes));
    expect(classes[0].edits).toEqual({ G18: 15.5, I19: null });
    expect(classes[0].aliases).toEqual({ حمدة: 18 });
  });
  it('rejects other JSON and drops malformed edits', () => {
    expect(() => unpackSession('{"a":1}')).toThrow();
    expect(() => unpackSession('not json')).toThrow();
    const t = JSON.stringify({ app: 'massar-voice-session', v: 1, classes: [{ fileName: 'a.xlsx', xlsx: '', edits: { G18: 12, 'x<y': 3, G19: 'bad' } }] });
    expect(unpackSession(t).classes[0].edits).toEqual({ G18: 12 });
  });
  it('names', () => {
    expect(isSessionFileName('massar-2026-11-29-1030.json')).toBe(true);
    expect(isSessionFileName('a.xlsx')).toBe(false);
    expect(sessionFileName(new Date(2026, 10, 29, 9, 5))).toBe('massar-2026-11-29-0905.json');
  });
});

describe('sameClass', () => {
  it('same title and students on the same rows', () => {
    expect(sameClass(file(roster()), file(roster()))).toBe(true);
    expect(sameClass(file(roster()), file(roster(), '1AC-2'))).toBe(false);
    const moved = roster();
    moved[0] = st(18, 'Z9', 'غيره');
    expect(sameClass(file(roster()), file(moved))).toBe(false);
  });
});

describe('mergeEdits (phone → computer)', () => {
  const local = { parsed: file(roster()), edits: { G18: 10 } as Record<string, number | null> };
  it('adds new scores, replaces different ones, keeps local-only ones', () => {
    const r = mergeEdits({ ...local, edits: { G18: 10, I20: 8 } }, { parsed: file(roster()), edits: { G18: 11, G20: 14, I18: 9 } });
    expect(r.edits).toEqual({ G18: 11, G20: 14, I18: 9, I20: 8 });
    expect(r.added).toBe(2);
    expect(r.changed).toBe(1);
    expect(r.skipped).toBe(0);
  });
  it('identical scores are not counted', () => {
    const r = mergeEdits(local, { parsed: file(roster()), edits: { G18: 10 } });
    expect(r.added + r.changed).toBe(0);
  });
  it('a value equal to the file drops the edit; the file score counts as "changed"', () => {
    const r = mergeEdits({ parsed: file(roster()), edits: { G19: 15 } }, { parsed: file(roster()), edits: { G19: 12 } });
    expect(r.edits).toEqual({});
    const r2 = mergeEdits({ parsed: file(roster()), edits: {} }, { parsed: file(roster()), edits: { G19: 13 } });
    expect(r2.changed).toBe(1); // 12 in the file → 13
  });
  it('skips cells that point at another student or a non-score column', () => {
    const other = roster();
    other[2] = st(20, 'Q7', 'آخر');
    const r = mergeEdits(local, { parsed: file(other), edits: { G20: 14, H18: 3, G99: 5 } });
    expect(r.skipped).toBe(3);
    expect(r.edits).toEqual({ G18: 10 });
  });
});

describe('pruneEdits', () => {
  it('drops edits the reopened file already has', () => {
    const saved = [st(18, 'A1', 'أحمد', 15), st(19, 'B2', 'سارة', 12), st(20, 'C3', 'يوسف')];
    expect(pruneEdits(file(saved), { G18: 15, G20: 9, I18: null })).toEqual({ G20: 9 });
  });
});
