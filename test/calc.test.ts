import { describe, expect, it } from 'vitest';
import { calcColumn, calcReady, type CalcSpec } from '../src/calc';
import { classSummary } from '../src/stats';
import { calcPreviewHtml, detailsHtml, type ViewClass } from '../src/statsView';

const base: CalcSpec = { fn: 'avg', src: ['G', 'I'], dst: 'K', points: 0, overwrite: false };
const st = (row: number, s: Record<string, number | null>) => ({ row, score: (c: string) => s[c] ?? null });
const run = (s: Partial<CalcSpec>, ...students: ReturnType<typeof st>[]) => calcColumn(students, { ...base, ...s }).map((r) => [r.value, r.status]);

describe('calcColumn', () => {
  it('average: normal rounding to 2 decimals, never to a quarter', () => {
    expect(run({}, st(18, { G: 12.75, I: 13 }), st(19, { G: 10, I: 14 }))).toEqual([[12.88, 'write'], [12, 'write']]);
    expect(run({ src: ['G', 'I', 'M'] }, st(18, { G: 10, I: 10, M: 11 }))).toEqual([[10.33, 'write']]);
  });
  it('a missing score skips the student; 0 is a score', () => {
    expect(run({}, st(18, { G: 12 }), st(19, { G: 0, I: 10 }))).toEqual([[null, 'missing'], [5, 'write']]);
  });
  it('keeps existing scores unless asked to replace them', () => {
    const s = [st(18, { G: 10, I: 12, K: 9 }), st(19, { G: 10, I: 12, K: 11 })];
    expect(run({}, ...s)).toEqual([[11, 'kept'], [11, 'same']]);
    expect(run({ overwrite: true }, ...s)).toEqual([[11, 'replace'], [11, 'same']]);
  });
  it('highest, and bonus capped at 20 (also into the same column)', () => {
    expect(run({ fn: 'max' }, st(18, { G: 9, I: 13.5 }))).toEqual([[13.5, 'write']]);
    expect(run({ fn: 'add', src: ['G'], dst: 'G', points: 1.5, overwrite: true }, st(18, { G: 10 }), st(19, { G: 19 }))).toEqual([[11.5, 'replace'], [20, 'replace']]);
  });
  it('calcReady', () => {
    expect(calcReady(base)).toBe(true);
    expect(calcReady({ ...base, src: ['G'] })).toBe(false);
    expect(calcReady({ ...base, dst: '' })).toBe(false);
    expect(calcReady({ ...base, fn: 'add', src: ['G'], points: 0 })).toBe(false);
    expect(calcReady({ ...base, fn: 'add', src: ['G'], points: 1 })).toBe(true);
  });
});

describe('dashboard: preview and table', () => {
  const exams = ['G', 'I', 'K', 'M'].map((col, i) => ({ col, label: col, short: 'f' + (i + 1), isFard: col !== 'M' }));
  const students = [
    { G: 12, I: 14, K: 16, M: 18 },
    { G: 12.75, I: 13, K: null, M: null },
  ].map((s, i) => ({ row: 18 + i, num: i + 1, name: 's' + i, entries: Object.fromEntries(Object.entries(s).map(([k, value]) => [k, { value }])) }));
  const c: ViewClass = { id: 'X', name: 'X', subject: '', exams, students, summary: classSummary({ students, exams, entry: (s, col) => s.entries[col] }) };

  it('preview counts exactly what will be written', () => {
    expect(calcPreviewHtml(c, base).writes).toBe(1);
    expect(calcPreviewHtml(c, { ...base, overwrite: true }).writes).toBe(2);
    expect(calcPreviewHtml(c, { ...base, src: ['G'] }).writes).toBe(0);
    expect(calcPreviewHtml(c, base).html).toContain('12.88');
  });
  it('shows the global score, grey while the activities are missing, and an input in the edited cell', () => {
    const html = detailsHtml(c, 'G', { key: 'num', dir: 1 }, { row: 19, col: 'K', text: '9', input: true });
    expect(html).toMatch(/<td class="avg hi">15\.00/);
    expect(html).toMatch(/<td class="avg tmp"[^>]*>12\.88/);
    expect(html.match(/id="statsCell"/g)).toHaveLength(1);
    expect(html).toContain('data-stats-cell="G:18"');
  });
});
