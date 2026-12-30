import { describe, expect, it } from 'vitest';
import {
  average,
  bandCounts,
  bandIndex,
  classSummary,
  completion,
  examStats,
  globalSummary,
  level,
  median,
  passRate,
  pctLabel,
  globalScore,
  round2,
  type Entry,
} from '../src/stats';

const v = (value: number | null, absent = false): Entry => ({ value, absent });

describe('basic numbers', () => {
  it('completion', () => {
    expect(completion(31, 38)).toBeCloseTo(81.58, 2);
    expect(completion(0, 0)).toBe(0);
    expect(completion(5, 5)).toBe(100);
  });
  it('average', () => {
    expect(average([10, 12, 14])).toBe(12);
    expect(average([])).toBeNull();
  });
  it('median: odd, even, unsorted, empty', () => {
    expect(median([15, 3, 9])).toBe(9);
    expect(median([4, 10, 12, 20])).toBe(11);
    expect(median([7])).toBe(7);
    expect(median([])).toBeNull();
  });
  it('pass rate counts ≥ 10', () => {
    expect(passRate([9.75, 10, 14, 5])).toBe(50);
    expect(passRate([])).toBeNull();
  });
  it('bands: lower bound included, 20 in the last band', () => {
    expect([0, 4.75, 5, 9.75, 10, 11.75, 12, 14, 15.75, 16, 20].map(bandIndex)).toEqual([0, 0, 1, 1, 2, 2, 3, 4, 4, 5, 5]);
    expect(bandCounts([0, 5, 10, 12, 14, 16, 20, 19.5])).toEqual([1, 1, 1, 1, 1, 3]);
  });
  it('level colours', () => {
    expect(level(0)).toBe('low');
    expect(level(49.9)).toBe('low');
    expect(level(50)).toBe('mid');
    expect(level(99.9)).toBe('mid');
    expect(level(100)).toBe('full');
  });
  it('pctLabel never rounds an incomplete column up to 100', () => {
    expect(pctLabel(81.58)).toBe(82);
    expect(pctLabel(99.7)).toBe(99);
    expect(pctLabel(100)).toBe(100);
  });
});

describe('examStats', () => {
  it('absents are done but left out of every score statistic', () => {
    const s = examStats([v(8), v(12), v(null, true), v(16), v(null), v(null, true)]);
    expect(s.total).toBe(6);
    expect(s.scored).toBe(3);
    expect(s.absent).toBe(2);
    expect(s.done).toBe(5);
    expect(s.missing).toBe(1);
    expect(s.pct).toBeCloseTo(83.33, 2);
    expect(s.average).toBe(12);
    expect(s.median).toBe(12);
    expect(s.max).toBe(16);
    expect(s.min).toBe(8);
    expect(s.passRate).toBeCloseTo(66.67, 2);
    expect(s.bands).toEqual([0, 1, 0, 1, 0, 1]);
  });
  it('an absent with a stray score is still only absent', () => {
    const s = examStats([v(3, true), v(15)]);
    expect(s.average).toBe(15);
    expect(s.done).toBe(2);
  });
  it('empty column', () => {
    const s = examStats([v(null), v(null), v(null)]);
    expect(s).toMatchObject({ done: 0, missing: 3, pct: 0, average: null, median: null, max: null, min: null, passRate: null });
    expect(s.bands).toEqual([0, 0, 0, 0, 0, 0]);
  });
  it('all absent: complete, but no score statistics', () => {
    const s = examStats([v(null, true), v(null, true)]);
    expect(s.pct).toBe(100);
    expect(s.average).toBeNull();
    expect(s.passRate).toBeNull();
  });
  it('no students', () => {
    expect(examStats([])).toMatchObject({ total: 0, pct: 0, average: null });
  });
});

describe('class and global summaries', () => {
  type St = { scores: Record<string, number | null>; abs?: string[] };
  const exams = [{ col: 'G' }, { col: 'I' }, { col: 'K' }, { col: 'M' }];
  const entry = (s: St, col: string): Entry => ({ value: s.scores[col], absent: s.abs?.includes(col) });
  const students: St[] = [
    { scores: { G: 12, I: 14, K: null, M: 18 } },
    { scores: { G: 8, I: null, K: null, M: null }, abs: ['I'] },
    { scores: { G: null, I: 10, K: null, M: 16 } },
  ];

  it('per exam and overall', () => {
    const c = classSummary({ students, exams, entry });
    expect(c.exams.G).toMatchObject({ done: 2, missing: 1, average: 10 });
    expect(c.exams.I).toMatchObject({ done: 3, absent: 1, average: 12, pct: 100 });
    expect(c.exams.K).toMatchObject({ done: 0, average: null });
    expect(c.exams.M.average).toBe(17);
    expect(c.done).toBe(7);
    expect(c.expected).toBe(12);
  });

  it('global = all classes × 4 columns', () => {
    const a = classSummary({ students, exams, entry });
    const b = classSummary({ students: [{ scores: { G: 1, I: 2, K: 3, M: 4 } }], exams, entry });
    expect(globalSummary([a, b])).toEqual({ done: 11, expected: 16, pct: (100 * 11) / 16 });
    expect(globalSummary([])).toEqual({ done: 0, expected: 0, pct: 0 });
  });

  it('global score: (average of the فروض × 3 + activities) / 4', () => {
    expect(globalScore([v(12), v(14), v(16)], [v(18)])).toEqual({ value: 15, partial: false });
    expect(globalScore([v(20), v(20), v(20)], [v(20)]).value).toBe(20);
    expect(globalScore([v(10), v(13), v(14)], [v(12.75)]).value).toBe(12.44); // 12.4375
  });
  it('global score uses the فروض entered so far; absents are left out', () => {
    expect(globalScore([v(12), v(16), v(null)], [v(18)])).toEqual({ value: 15, partial: false });
    expect(globalScore([v(12), v(5, true), v(16)], [v(18)]).value).toBe(15);
  });
  it('global score is partial without activities or without any فرض', () => {
    expect(globalScore([v(12), v(13)], [v(null)])).toEqual({ value: 12.5, partial: true });
    expect(globalScore([v(null)], [v(17)])).toEqual({ value: 17, partial: true });
    expect(globalScore([v(null)], [v(null)])).toEqual({ value: null, partial: false });
  });
  it('round2: normal rounding, not to a quarter', () => {
    expect([12.543, 12.45, 12.875, 12.125, 1.005, 12.5].map(round2)).toEqual([12.54, 12.45, 12.88, 12.13, 1.01, 12.5]);
  });
});
