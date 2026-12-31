import { describe, expect, it } from 'vitest';
import { classSummary } from '../src/stats';
import { detailsHtml, orderClasses, overviewHtml, type ViewClass } from '../src/statsView';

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
  it('by success rate in the given exam: lowest first, classes with no score there last', () => {
    const withScores = (name: string, values: (number | null)[]) => {
      const c = cls(name, {});
      values.forEach((v, i) => (c.students[i].entries.G = { value: v }));
      c.summary = classSummary({ students: c.students, exams, entry: (s, col) => s.entries[col] });
      return c;
    };
    const P = withScores('P', [12, 15, 8, 9]); // 50 %
    const Q = withScores('Q', [12, 14, 16]); // 100 %
    const R = withScores('R', [4, 6, 11]); // 33 %
    const E = withScores('E', []); // no scores
    expect(names(orderClasses([Q, E, P, R], 'pass', 'G'))).toEqual(['R', 'P', 'Q', 'E']);
  });
  it('does not change the input', () => {
    const list = [A, B, C, D];
    orderClasses(list, 'name');
    expect(names(list)).toEqual(['3APIC-2', '1APIC-2', '2APIC-1', '10APIC-1']);
  });
});

describe('«done» check on the class cards', () => {
  const [a, b] = [cls('A', {}), { ...cls('B', {}), done: true }];
  const html = overviewHtml([a, b], { done: 0, expected: 80, pct: 0 }, 'name', 'G');
  it('red until the teacher marks the class, then green; never inside the card button', () => {
    expect(html).toMatch(/class="st-done no" data-stats-done="[^"]*" aria-pressed="false"/);
    expect(html).toMatch(/class="st-done yes" data-stats-done="[^"]*" aria-pressed="true"/);
    expect(html).not.toMatch(/<button(?:(?!<\/button>)[\s\S])*<button/);
  });
  it('counts the finished classes', () => {
    expect(html.replace(/<[^>]*>/g, '')).toContain('الأقسام المنتهية: 1/2');
  });
});

it('a score of 0 has its own colour; an empty cell and 0.25 do not', () => {
  const c = cls('Z', {});
  [0, 0.25, null].forEach((v, i) => (c.students[i].entries.G = { value: v }));
  c.summary = classSummary({ students: c.students, exams, entry: (s, col) => s.entries[col] });
  const html = detailsHtml(c, 'G', { key: 'num', dir: 1 });
  const classOf = (row: number) => new RegExp(`<td class="([^"]*)" data-stats-cell="G:${row}"`).exec(html)?.[1];
  expect([18, 19, 20].map(classOf)).toEqual(['zero', 'lo', 'empty']);
});

describe('overview cards: students with ≥ 10 per فرض', () => {
  const c = cls('X', { G: 4, M: 10 });
  c.students[0].entries.G = { value: 9.75 };
  c.students[1].entries.G = { value: 10 };
  c.summary = classSummary({ students: c.students, exams, entry: (s, col) => s.entries[col] });
  const html = overviewHtml([c], { done: 14, expected: 40, pct: 35 }, 'pass', 'M');

  it('counts out of the whole class, says so when nothing is entered, skips the activities', () => {
    const cells = html.split('class="st-pass').slice(3).map((x) => x.slice(x.indexOf('>') + 1, x.indexOf('</div>')).replace(/<[^>]*>/g, ' ').replace(/ +/g, ' ').trim());
    expect(cells).toEqual(['f1 3/10', 'f2 لم يُدخل بعد', 'f3 لم يُدخل بعد']);
  });
  it('sorting by success while entering the activities uses a فرض that is shown', () => {
    expect(html).toContain('الأقل نجاحاً أولاً في f1');
  });
});

describe('details: success rate next to the completion rate', () => {
  it('shows the share of scored students with ≥ 10, and how many are under 10', () => {
    const c = cls('X', { G: 4 }); // 4 scored, all 12
    c.students[0].entries.G = { value: 8 };
    c.students[1].entries.G = { value: 9.75 };
    c.summary = classSummary({ students: c.students, exams, entry: (s, col) => s.entries[col] });
    const html = detailsHtml(c, 'G', { key: 'num', dir: 1 });
    const rates = html.slice(html.indexOf('st-rates'), html.indexOf('st-missing'));
    expect(rates).toContain('نسبة التقدم');
    expect(rates).toContain('نسبة النجاح');
    expect(rates).toMatch(/>50%</);
    expect(rates).toMatch(/2\/4<\/bdi> ناجح · <bdi class="num">2<\/bdi> أقل من 10/);
  });
  it('no scores yet: a dash, not 0 %', () => {
    const html = detailsHtml(cls('Y', {}), 'G', { key: 'num', dir: 1 });
    expect(html).toContain('لا توجد نقط بعد');
  });
});
