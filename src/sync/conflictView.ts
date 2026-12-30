/** The «which score to keep?» list, shown when two devices disagree (pure HTML, wired in main.ts). */
import type { MassarFile } from '../xlsx/massar';
import type { Conflict, Pick } from './engine';

export type Choice = Pick | null;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const score = (v: number | null) => (v === null ? 'فارغة' : v.toFixed(2));

function when(ms: number): string {
  if (!ms) return 'وقت غير معروف';
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `<bdi dir="ltr">${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}</bdi>`;
}

/** The newer score is suggested when both times are known; otherwise the user has to choose. */
export function defaultPicks(list: Conflict[]): Choice[] {
  return list.map((x) => (x.mineAt && x.theirsAt && x.mineAt !== x.theirsAt ? (x.mineAt > x.theirsAt ? 'mine' : 'theirs') : null));
}

export function conflictsHtml(parsed: MassarFile, list: Conflict[], picks: Choice[]): string {
  const opt = (i: number, pick: Pick, label: string, v: number | null, at: number) =>
    `<button type="button" class="cf-opt" data-cf="${pick}" data-i="${i}" aria-pressed="${picks[i] === pick}"><small>${label}</small><b>${score(v)}</b><small>${when(at)}</small></button>`;
  const rows = list.map((x, i) => {
    const row = Number(x.ref.replace(/^[A-Z]+/, ''));
    const col = x.ref.replace(/\d+$/, '');
    const st = parsed.students.find((s) => s.row === row);
    const exam = parsed.exams.find((e) => e.col === col);
    return `<li><div class="cf-who"><b>${esc(st?.name ?? '')}</b> <span>· ${esc(exam?.label ?? col)}</span></div>
      <div class="cf-two">${opt(i, 'mine', 'هذا الجهاز', x.mine, x.mineAt)}${opt(i, 'theirs', 'الجهاز الآخر', x.theirs, x.theirsAt)}</div></li>`;
  });
  return `<h3>⚠ نقط مختلفة بين الجهازين: ${esc(parsed.className)}</h3>
    <p>اختر النقطة الصحيحة لكل تلميذ (${list.length}). لن يتغيّر شيء منها قبل أن تضغط «اعتماد».</p>
    <div class="cf-all"><button type="button" class="btn ghost" data-cf="mine">الكل: هذا الجهاز</button><button type="button" class="btn ghost" data-cf="theirs">الكل: الجهاز الآخر</button></div>
    <ol class="cf-list">${rows.join('')}</ol>`;
}
