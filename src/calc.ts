/**
 * «🧮 حساب»: fill one exam column from others (average, highest, bonus). Pure, no DOM.
 * Results get normal rounding to 2 decimals (12.875 → 12.88): the 0.25 steps only
 * apply to scores typed or said by hand.
 */
import { average, round2 } from './stats';

export type CalcFn = 'avg' | 'max' | 'add';
export interface CalcSpec {
  fn: CalcFn;
  /** exam columns to read ('add' uses the first one only) */
  src: string[];
  /** exam column that receives the result */
  dst: string;
  /** 'add' only */
  points: number;
  /** also replace scores already in `dst` */
  overwrite: boolean;
}
export type CalcStatus =
  | 'write' // empty cell → result
  | 'replace' // existing score → result
  | 'same' // the result is already there
  | 'kept' // has another score and `overwrite` is off
  | 'missing'; // one of the scores to read is empty
export interface CalcRow {
  row: number;
  old: number | null;
  value: number | null;
  status: CalcStatus;
}

/** Enough chosen to compute something? */
export function calcReady(s: CalcSpec): boolean {
  if (!s.dst) return false;
  return s.fn === 'add' ? s.src.length === 1 && s.points > 0 : s.src.length >= 2;
}

export function calcColumn(students: { row: number; score: (col: string) => number | null }[], s: CalcSpec): CalcRow[] {
  return students.map((st) => {
    const old = st.score(s.dst);
    const read = s.src.map(st.score);
    if (!read.length || read.some((v) => v === null)) return { row: st.row, old, value: null, status: 'missing' };
    const v = read as number[];
    const raw = s.fn === 'avg' ? average(v)! : s.fn === 'max' ? Math.max(...v) : v[0] + s.points;
    const value = Math.min(20, round2(raw));
    const status = old === null ? 'write' : old === value ? 'same' : s.overwrite ? 'replace' : 'kept';
    return { row: st.row, old, value, status };
  });
}
