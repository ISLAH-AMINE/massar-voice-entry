/**
 * Find a student by name across every open class. Pure, no DOM.
 * Same fuzzy matching as the entry box (Arabic / Latin, small mistakes, any word order),
 * but it only lists: the user always picks, so nothing is hidden by a "sure" match.
 */
import type { Match, Named, NameIndex } from './names';

export interface SearchClass<T extends Named> {
  id: string;
  index: NameIndex<T>;
}
export interface Hit<T extends Named> extends Match<T> {
  classId: string;
}

/** `queries`: the typed text, or every reading the speech engine gave; a student keeps their best score. */
export function searchAll<T extends Named>(classes: SearchClass<T>[], queries: string[]): Hit<T>[] {
  const hits: Hit<T>[] = [];
  for (const c of classes) {
    const best = new Map<T, number>();
    for (const q of queries)
      for (const m of c.index.search(q)) if (m.score > (best.get(m.student) ?? 0)) best.set(m.student, m.score);
    for (const [student, score] of best) hits.push({ classId: c.id, student, score });
  }
  return hits.sort((a, b) => b.score - a.score || a.student.name.localeCompare(b.student.name, 'ar'));
}
