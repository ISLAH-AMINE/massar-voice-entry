import { describe, expect, it } from 'vitest';
import { classSummary } from '../src/stats';
import { orderClasses, type ViewClass } from '../src/statsView';

const exams = ['G', 'I', 'K', 'M'].map((col, i) => ({ col, label: col, short: 'f' + (i + 1), isFard: col !== 'M' }));
/** A class of 10 students where `filled[col]` students have a score. */
function cls(name: string, filled: Record<string, number>): ViewClass {
  const students = Array.from({ length: 10 }, (_, i) => ({
    row: 18 + i,
    num: i + 1,
    name: 's' + i,
    entries: Object.fromEntries(exams.map((e) => [e.col, { value: i < (filled[e.col] ?? 0) ? 12 : null }])),
  }));
  return { id: name, name, subject: '', exams, students, summary: classSummary({ students, exams, entry: (s, c) => s.entries[c] }) };
}

describe('orderClasses', () => {
  // Fard 1 progress: A 90 %, B 60 %, C 0 %, D 60 %; overall: A 22.5 %, B 40 %, C 50 %, D 15 %
  const A = cls('3APIC-2', { G: 9 });
  const B = cls('1APIC-2', { G: 6, I: 6, K: 4 });
  const C = cls('2APIC-1', { I: 10, K: 10 });
  const D = cls('10APIC-1', { G: 6 });
  const names = (l: ViewClass[]) => l.map((c) => c.name);

  it('by the selected exam: least complete first, ties by overall progress', () => {
    expect(names(orderClasses([A, B, C, D], 'G'))).toEqual(['2APIC-1', '10APIC-1', '1APIC-2', '3APIC-2']);
  });
  it('by all columns', () => {
    expect(names(orderClasses([A, B, C, D], 'all'))).toEqual(['10APIC-1', '3APIC-2', '1APIC-2', '2APIC-1']);
  });
  it('by name, numbers in natural order', () => {
    expect(names(orderClasses([A, B, C, D], 'name'))).toEqual(['1APIC-2', '2APIC-1', '3APIC-2', '10APIC-1']);
  });
  it('does not change the input', () => {
    const list = [A, B, C, D];
    orderClasses(list, 'name');
    expect(names(list)).toEqual(['3APIC-2', '1APIC-2', '2APIC-1', '10APIC-1']);
  });
});
