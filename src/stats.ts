/**
 * Statistics for the «الإحصائيات» dashboard. Pure functions, no DOM.
 *
 * "Done" = a score entered OR the student marked absent.
 * Absents count as done but are left out of every score statistic
 * (average, median, highest, lowest, pass rate, distribution).
 */

export interface Entry {
  /** score 0–20, null = empty */
  value: number | null;
  absent?: boolean;
}

/** Score bands of the distribution chart: [0,5) [5,10) [10,12) [12,14) [14,16) [16,20] */
export const BANDS = [
  { from: 0, to: 5, label: '0–5' },
  { from: 5, to: 10, label: '5–10' },
  { from: 10, to: 12, label: '10–12' },
  { from: 12, to: 14, label: '12–14' },
  { from: 14, to: 16, label: '14–16' },
  { from: 16, to: 20, label: '16–20' },
] as const;

export const PASS_MARK = 10;

export interface ExamStats {
  total: number; // students in the class
  scored: number; // with a score (not absent)
  absent: number;
  done: number; // scored + absent
  missing: number; // total - done
  /** 0–100, done / total (0 when the class is empty) */
  pct: number;
  average: number | null;
  median: number | null;
  max: number | null;
  min: number | null;
  /** number of students with ≥ 10 */
  passed: number;
  /** 0–100, share of scored students with ≥ 10; null when nobody is scored */
  passRate: number | null;
  /** count per band of BANDS */
  bands: number[];
}

export const isDoneEntry = (e: Entry) => !!e.absent || e.value !== null;

/** Scores that count for statistics: entered and not absent. */
export function scoredValues(entries: Entry[]): number[] {
  return entries.filter((e) => !e.absent && e.value !== null).map((e) => e.value as number);
}

export function completion(done: number, total: number): number {
  return total > 0 ? (100 * done) / total : 0;
}

export function average(values: number[]): number | null {
  if (!values.length) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function passRate(values: number[], mark = PASS_MARK): number | null {
  if (!values.length) return null;
  return (100 * values.filter((v) => v >= mark).length) / values.length;
}

/** Index in BANDS; each band includes its lower bound, the last one also includes 20. */
export function bandIndex(v: number): number {
  for (let i = BANDS.length - 1; i >= 0; i--) if (v >= BANDS[i].from) return i;
  return 0;
}

export function bandCounts(values: number[]): number[] {
  const out = BANDS.map(() => 0);
  for (const v of values) out[bandIndex(v)]++;
  return out;
}

export function examStats(entries: Entry[]): ExamStats {
  const values = scoredValues(entries);
  const absent = entries.filter((e) => e.absent).length;
  const done = entries.filter(isDoneEntry).length;
  return {
    total: entries.length,
    scored: values.length,
    absent,
    done,
    missing: entries.length - done,
    pct: completion(done, entries.length),
    average: average(values),
    median: median(values),
    max: values.length ? Math.max(...values) : null,
    min: values.length ? Math.min(...values) : null,
    passed: values.filter((v) => v >= PASS_MARK).length,
    passRate: passRate(values),
    bands: bandCounts(values),
  };
}

/** Progress colour level: red < 50 %, orange 50–99 %, green at 100 %. */
export function level(pct: number): 'low' | 'mid' | 'full' {
  if (pct >= 100) return 'full';
  return pct < 50 ? 'low' : 'mid';
}

/** Normal rounding to 2 decimals: 12.543 → 12.54, 12.875 → 12.88 (never to a quarter). */
export function round2(v: number): number {
  return Math.round((v + 1e-9) * 100) / 100;
}

/**
 * A student's global score: (average of the فروض × 3 + الأنشطة × 1) / 4, rounded to 2 decimals.
 * Uses the فروض entered so far. `partial`: the فروض or the activities are missing, so it is
 * only what exists for now.
 */
export function globalScore(fards: Entry[], activities: Entry[]): { value: number | null; partial: boolean } {
  const f = average(scoredValues(fards));
  const a = average(scoredValues(activities));
  if (f !== null && a !== null) return { value: round2((f * 3 + a) / 4), partial: false };
  const only = f ?? a;
  return { value: only === null ? null : round2(only), partial: only !== null };
}

/** Rounded percentage for display: 82.4 → 82, but 99.6 stays 99 (never shows 100 % unless complete). */
export function pctLabel(pct: number): number {
  return pct >= 100 ? 100 : Math.min(99, Math.round(pct));
}

/** A class: students × exams. */
export interface ClassInput<S> {
  students: S[];
  exams: { col: string }[];
  entry: (s: S, col: string) => Entry;
}

export interface ClassSummary {
  exams: Record<string, ExamStats>;
  done: number;
  expected: number;
  pct: number;
}

export function classSummary<S>(c: ClassInput<S>): ClassSummary {
  const exams: Record<string, ExamStats> = {};
  let done = 0;
  for (const e of c.exams) {
    const st = examStats(c.students.map((s) => c.entry(s, e.col)));
    exams[e.col] = st;
    done += st.done;
  }
  const expected = c.students.length * c.exams.length;
  return { exams, done, expected, pct: completion(done, expected) };
}

/** All classes together: entries done / expected (every class × every exam column). */
export function globalSummary(summaries: ClassSummary[]): { done: number; expected: number; pct: number } {
  const done = summaries.reduce((a, s) => a + s.done, 0);
  const expected = summaries.reduce((a, s) => a + s.expected, 0);
  return { done, expected, pct: completion(done, expected) };
}
