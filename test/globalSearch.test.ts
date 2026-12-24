import { describe, expect, it } from 'vitest';
import { NameIndex } from '../src/match/names';
import { searchAll } from '../src/match/globalSearch';

const cls = (id: string, names: string[]) => ({ id, index: new NameIndex(names.map((name, i) => ({ name, row: 18 + i }))) });
const A = cls('1A', ['بوزيدي عمران', 'الإدريسي محمد', 'الفاسي اية']);
const B = cls('2B', ['بناني محمد', 'التازي عمران', 'الإدريسي محمد']);
const found = (...q: string[]) => searchAll([A, B], q).map((h) => `${h.classId}:${h.student.name}`);

describe('searchAll: a student in any class', () => {
  it('finds students of every class, the same name in two classes included', () => {
    expect(found('الادريسي محمد').slice(0, 2).sort()).toEqual(['1A:الإدريسي محمد', '2B:الإدريسي محمد']);
    expect(found('عمران').sort()).toEqual(['1A:بوزيدي عمران', '2B:التازي عمران']);
  });
  it('any word order, small mistakes, Latin letters', () => {
    expect(found('عمران بوزدي')[0]).toBe('1A:بوزيدي عمران');
    expect(found('bouzidi')[0]).toBe('1A:بوزيدي عمران');
  });
  it('the first letters are enough, with or without ال', () => {
    expect(found('بن')).toEqual(['2B:بناني محمد']);
    expect(found('فا')).toEqual(['1A:الفاسي اية']);
    expect(found('تا عم')).toEqual(['2B:التازي عمران']);
  });
  it('several speech readings: the best one counts, each student once', () => {
    const r = found('كلام اخر', 'الفاسي اية', 'الفاسي');
    expect(r[0]).toBe('1A:الفاسي اية');
    expect(new Set(r).size).toBe(r.length);
  });
  it('a learned alias is added to the results without hiding the others', () => {
    const C = cls('3C', ['منصوري سعد', 'العلوي سعيد']);
    C.index.addAlias('سعيد', C.index.at(1)!);
    const names = searchAll([C], ['سعيد']).map((h) => h.student.name);
    expect(names).toContain('منصوري سعد');
    expect(names).toContain('العلوي سعيد');
  });
  it('nothing for an empty or unknown name', () => {
    expect(found('')).toEqual([]);
    expect(found('  ')).toEqual([]);
    expect(found('خرخرخ')).toEqual([]);
  });
});
