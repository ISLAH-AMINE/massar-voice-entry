/**
 * «الإحصائيات» dashboard: HTML for the overview and the class details.
 * Pure string builders (no state, no events): main.ts wires the clicks through data-* attributes:
 *   data-stats-class="<id>"   open a class
 *   data-stats-back           back to the overview
 *   data-stats-exam="<col>"   pick the exam
 *   data-stats-missing="<row>" enter this student's score
 *   data-stats-sort="<key>"   sort the student table
 *   data-stats-cell="<col>:<row>" edit this score
 *   data-stats-calc           open «🧮 حساب»
 *   data-stats-undo           undo the last change
 *   data-stats-done="<id>"    mark the class as done / to review
 */
import { BANDS, PASS_MARK, globalScore, level, pctLabel, round2, type ClassSummary, type Entry, type ExamStats } from './stats';
import { calcColumn, calcReady, type CalcSpec } from './calc';

export interface ViewExam {
  col: string;
  label: string; // «الفرض الأول»
  short: string; // «فرض 1»
  isFard: boolean; // a test (not the activities column): part of the progression line
}
export interface ViewStudent {
  row: number;
  num: number; // position in the list (1-based, as in the app)
  name: string;
  entries: Record<string, Entry>;
}
export interface ViewClass {
  id: string;
  name: string;
  subject: string;
  exams: ViewExam[];
  students: ViewStudent[];
  summary: ClassSummary;
  done?: boolean; // the teacher is satisfied with the scores
}
export interface TableSort {
  key: string; // 'num' | 'name' | 'avg' | exam col
  dir: 1 | -1;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const f2 = (v: number | null) => (v == null ? '—' : round2(v).toFixed(2));
const num = (s: string | number) => `<bdi class="num">${s}</bdi>`; // Western digits, isolated from the RTL text

/** One labelled progress bar: colour + % + ✓ (never colour alone). */
function bar(label: string, done: number, total: number, pct: number, title = ''): string {
  const lv = level(pct);
  const p = pctLabel(pct);
  return `<div class="st-bar ${lv}" title="${esc(title || label)}">
    <span class="st-bar-label">${esc(label)}</span>
    <span class="st-track" role="progressbar" aria-valuenow="${p}" aria-valuemin="0" aria-valuemax="100" aria-label="${esc(label)}"><span style="width:${pct}%"></span></span>
    <span class="st-bar-count">${num(`${done}/${total}`)}</span>
    <span class="st-bar-pct">${lv === 'full' ? '✓ ' : ''}${num(p + '%')}</span>
  </div>`;
}

function ring(pct: number, done: number, expected: number): string {
  const r = 52;
  const len = 2 * Math.PI * r;
  const lv = level(pct);
  return `<div class="st-ring ${lv}">
    <svg viewBox="0 0 120 120" aria-hidden="true">
      <circle cx="60" cy="60" r="${r}" class="st-ring-bg"/>
      <circle cx="60" cy="60" r="${r}" class="st-ring-fg" stroke-dasharray="${(len * pct) / 100} ${len}" transform="rotate(-90 60 60)"/>
    </svg>
    <div class="st-ring-text"><b>${lv === 'full' ? '✓ ' : ''}${num(pctLabel(pct) + '%')}</b><small>${num(`${done}/${expected}`)}</small></div>
  </div>`;
}

// ---------- screen 1: overview ----------
/** Card order: 'name' (1APIC-2, 2APIC-1, 3APIC-1…), 'all' (all columns), 'pass' (students with ≥ 10), or an exam column. */
export type ClassOrder = string;

const byName = (a: ViewClass, b: ViewClass) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

/**
 * Least complete first for the chosen exam (ties: overall progress, then name); or by class name;
 * or 'pass': smallest share of the class with ≥ 10 first in `passCol` (the n/total on the cards),
 * classes with no score there last.
 */
export function orderClasses(classes: ViewClass[], order: ClassOrder, passCol = classes[0]?.exams[0]?.col ?? ''): ViewClass[] {
  if (order === 'name') return [...classes].sort(byName);
  if (order === 'pass') {
    const rate = (c: ViewClass) => {
      const s = c.summary.exams[passCol];
      return s?.scored ? s.passed / s.total : null;
    };
    return [...classes].sort((a, b) => {
      const ra = rate(a), rb = rate(b);
      if (ra == null || rb == null) return (ra == null ? 1 : 0) - (rb == null ? 1 : 0) || byName(a, b);
      return ra - rb || byName(a, b);
    });
  }
  const pct = (c: ViewClass) => (order === 'all' ? c.summary.pct : c.summary.exams[order]?.pct ?? c.summary.pct);
  return [...classes].sort((a, b) => pct(a) - pct(b) || a.summary.pct - b.summary.pct || byName(a, b));
}

/** «فرض 1: 12/35» for every فرض (not الأنشطة): students with ≥ 10 out of the class. */
function passCounts(c: ViewClass, keyCol: string | null): string {
  const cells = c.exams
    .filter((e) => e.isFard)
    .map((e) => {
      const s = c.summary.exams[e.col];
      const value = s.scored ? `<b>${num(`${s.passed}/${s.total}`)}</b>` : '<em>لم يُدخل بعد</em>';
      return `<div class="st-pass${e.col === keyCol ? ' sorted' : ''}"><span>${esc(e.short)}</span>${value}</div>`;
    })
    .join('');
  return `<div class="st-passes"><span class="st-passes-title">الحاصلون على ${num(PASS_MARK)} أو أكثر</span>${cells}</div>`;
}

/** Green = satisfied with this class; red = scores still to review. One tap switches. */
function doneButton(c: ViewClass): string {
  return `<button type="button" class="st-done ${c.done ? 'yes' : 'no'}" data-stats-done="${esc(c.id)}" aria-pressed="${!!c.done}" aria-label="${esc(c.name)}: القسم منتهٍ" title="${c.done ? 'أنا راضٍ عن النقط: القسم منتهٍ — اضغط لإرجاعه للمراجعة' : 'ما زالت النقط تحتاج مراجعة — اضغط عندما ينتهي القسم'}"><i aria-hidden="true">${c.done ? '✓' : ''}</i>${c.done ? 'منتهٍ' : 'للمراجعة'}</button>`;
}

export function overviewHtml(classes: ViewClass[], global: { done: number; expected: number; pct: number }, order: ClassOrder, currentCol: string): string {
  if (!classes.length) return `<p class="st-empty">افتح ملفات Massar لرؤية الإحصائيات</p>`;
  const exams = classes[0].exams;
  const curExam = exams.find((e) => e.col === currentCol) ?? exams[0];
  const passExam = curExam?.isFard ? curExam : exams.find((e) => e.isFard) ?? curExam; // the cards show no count for الأنشطة
  const sorted = orderClasses(classes, order, passExam?.col);
  const left = global.expected - global.done;
  const sortCol = exams.some((e) => e.col === order) ? order : null;
  const opt = (value: string, label: string) => `<button class="${value === order ? 'active' : ''}" aria-pressed="${value === order}" data-stats-order="${esc(value)}">${esc(label)}</button>`;
  const orderBar = `<div class="st-order"><span class="st-sub">الترتيب:</span><div class="st-order-opts">${exams.map((e) => opt(e.col, e.short)).join('')}${opt('all', 'الكل')}${opt('pass', 'النجاح')}${opt('name', 'الاسم')}</div></div>`;
  const hint =
    order === 'name'
      ? 'حسب اسم القسم'
      : order === 'pass'
        ? `الأقل نجاحاً أولاً في ${esc(passExam?.short ?? '')}`
        : `الأقل تقدماً أولاً${sortCol ? ` في ${esc(exams.find((e) => e.col === sortCol)!.short)}` : ' (كل الأعمدة)'}`;
  const cards = sorted
    .map((c) => {
      const bars = c.exams
        .map((e) => {
          const s = c.summary.exams[e.col];
          const b = bar(e.short, s.done, s.total, s.pct, `${e.label}: ${s.done}/${s.total}`);
          return e.col === sortCol ? b.replace('class="st-bar ', 'class="st-bar sorted ') : b;
        })
        .join('');
      return `<div class="st-class ${c.done ? 'is-done' : 'to-review'}"><button class="st-card st-open" data-stats-class="${esc(c.id)}">
        <div class="st-card-head">
          <b class="st-class-name">${esc(c.name)}</b>
          <span class="st-sub">${num(c.students.length)} تلميذ</span>
          <span class="st-go" aria-hidden="true">‹</span>
        </div>
        ${bars}
        ${passCounts(c, order === 'pass' ? passExam?.col ?? null : null)}
      </button>${doneButton(c)}</div>`;
    })
    .join('');
  return `<div class="st-page">
    <h2 class="st-title">الإحصائيات</h2>
    <section class="st-card st-global">
      ${ring(global.pct, global.done, global.expected)}
      <div class="st-global-text">
        <b>التقدم العام</b>
        <span>${num(global.done)} من ${num(global.expected)} نقطة مُدخلة</span>
        <span class="st-sub">${classes.length} أقسام × ${classes[0]?.exams.length ?? 4} أعمدة · ${left ? `بقيت ${num(left)}` : 'اكتمل كل شيء ✓'}</span>
        <span class="st-sub">الأقسام المنتهية: ${num(`${classes.filter((c) => c.done).length}/${classes.length}`)}</span>
      </div>
    </section>
    ${orderBar}
    <p class="st-hint">${hint} — اضغط على قسم للتفاصيل</p>
    <div class="st-grid">${cards}</div>
  </div>`;
}

// ---------- screen 2: class details ----------
/** Success rate (≥ 10) among the students who have a score: neutral colour, it's a result, not a to-do. */
function successRate(s: ExamStats): string {
  const passN = s.passed;
  const p = s.passRate == null ? null : Math.round(s.passRate);
  return `<div class="st-rate success">
    <div class="st-big"><b>${p == null ? '—' : num(p + '%')}</b><span>نسبة النجاح (≥ ${PASS_MARK})</span></div>
    <div class="st-track big" role="progressbar" aria-label="نسبة النجاح" aria-valuenow="${p ?? 0}" aria-valuemin="0" aria-valuemax="100"><span style="width:${s.passRate ?? 0}%"></span></div>
    <p class="st-sub">${s.scored ? `${num(`${passN}/${s.scored}`)} ناجح · ${num(s.scored - passN)} أقل من ${PASS_MARK}` : 'لا توجد نقط بعد'}</p>
  </div>`;
}

function tiles(c: ViewClass, col: string): string {
  const s = c.summary.exams[col];
  const tile = (label: string, value: string, extra = '') => `<div class="st-tile"><b>${value}</b><span>${label}</span>${extra}</div>`;
  return `<div class="st-tiles">
    ${tile('المعدل', num(f2(s.average)))}
    ${tile('الوسيط', num(f2(s.median)))}
    ${tile('أعلى نقطة', num(f2(s.max)))}
    ${tile('أدنى نقطة', num(f2(s.min)))}
    ${tile('الغياب', num(s.absent))}
  </div>`;
}

function distribution(c: ViewClass, col: string): string {
  const counts = c.summary.exams[col].bands;
  const max = Math.max(1, ...counts);
  const W = 330;
  const H = 170;
  const top = 22;
  const base = 140;
  const gap = 10;
  const bw = (W - gap * (BANDS.length + 1)) / BANDS.length;
  const bars = counts
    .map((n, i) => {
      const x = gap + i * (bw + gap);
      const h = n ? Math.max(4, ((base - top) * n) / max) : 0;
      const y = base - h;
      const pass = BANDS[i].from >= PASS_MARK;
      return `<g class="st-dbar ${pass ? 'pass' : 'fail'}">
        <title>${BANDS[i].label}: ${n} تلميذ</title>
        <rect class="hit" x="${x - gap / 2}" y="${top - 18}" width="${bw + gap}" height="${H - top + 18}"/>
        ${n ? `<path d="M${x},${base} V${y + 4} q0,-4 4,-4 H${x + bw - 4} q4,0 4,4 V${base} Z"/>` : ''}
        <text x="${x + bw / 2}" y="${y - 6}" class="v">${n}</text>
        <text x="${x + bw / 2}" y="${base + 18}" class="l">${BANDS[i].label}</text>
      </g>`;
    })
    .join('');
  const passX = gap + 2 * (bw + gap) - gap / 2;
  return `<svg class="st-dist" viewBox="0 0 ${W} ${H}" role="img" aria-label="توزيع النقط" dir="ltr">
    <line x1="0" x2="${W}" y1="${base}" y2="${base}" class="axis"/>
    <line x1="${passX}" x2="${passX}" y1="${top - 14}" y2="${base}" class="passline"/>
    <text x="${passX + 4}" y="${top - 6}" class="passlabel">${PASS_MARK}</text>
    ${bars}
  </svg>`;
}

function progression(c: ViewClass): string {
  const pts = c.exams
    .filter((e) => e.isFard)
    .map((e) => ({ e, avg: c.summary.exams[e.col].average }))
    .filter((p): p is { e: ViewExam; avg: number } => p.avg != null);
  if (!pts.length) return `<p class="st-sub">لا توجد نقط بعد</p>`;
  const W = 330;
  const H = 170;
  const L = 34;
  const R = 22;
  const T = 24;
  const B = 140;
  const y = (v: number) => B - ((B - T) * v) / 20;
  const x = (i: number) => (pts.length === 1 ? (L + W - R) / 2 : L + ((W - R - L) * i) / (pts.length - 1));
  const grid = [0, 10, 20]
    .map((g) => `<line x1="${L}" x2="${W - R}" y1="${y(g)}" y2="${y(g)}" class="${g === 10 ? 'passline' : 'grid'}"/><text x="${L - 6}" y="${y(g) + 4}" class="ytick">${g}</text>`)
    .join('');
  const line = pts.length > 1 ? `<polyline points="${pts.map((p, i) => `${x(i)},${y(p.avg)}`).join(' ')}" class="st-line"/>` : '';
  const dots = pts
    .map(
      (p, i) => `<g><title>${esc(p.e.label)}: ${p.avg.toFixed(2)}</title>
      <circle cx="${x(i)}" cy="${y(p.avg)}" r="14" class="hit"/>
      <circle cx="${x(i)}" cy="${y(p.avg)}" r="5" class="st-dot"/>
      <text x="${x(i)}" y="${y(p.avg) - 12}" class="v">${p.avg.toFixed(2)}</text>
      <text x="${x(i)}" y="${B + 20}" class="l">${esc(p.e.short)}</text></g>`,
    )
    .join('');
  const diff = pts.length > 1 ? pts[pts.length - 1].avg - pts[0].avg : null;
  const trend =
    diff == null
      ? `<p class="st-sub">يظهر الخط عندما يكون لفرضين على الأقل نقط</p>`
      : `<p class="st-trend ${diff >= 0 ? 'up' : 'down'}">${diff >= 0 ? '▲' : '▼'} ${num((diff >= 0 ? '+' : '') + diff.toFixed(2))} من ${esc(pts[0].e.short)} إلى ${esc(pts[pts.length - 1].e.short)}</p>`;
  return `<svg class="st-prog" viewBox="0 0 ${W} ${H + 10}" role="img" aria-label="تطور معدل القسم" dir="ltr">${grid}${line}${dots}</svg>${trend}`;
}

/** The score being changed in the table. */
export interface CellEdit {
  row: number;
  col: string;
  text: string;
  /** computer: typed in the cell itself; phone: on the number pad (the cell is only marked) */
  input: boolean;
}

function cell(e: Entry | undefined, col: string, row: number, edit?: CellEdit): string {
  if (e?.absent) return `<td class="abs" title="غائب">غ</td>`;
  const v = e?.value ?? null;
  const at = `data-stats-cell="${esc(col)}:${row}"`;
  if (edit?.input)
    return `<td class="editing" ${at}><input id="statsCell" inputmode="decimal" autocomplete="off" dir="ltr" aria-label="النقطة" value="${esc(edit.text)}" /></td>`;
  const on = edit ? ' editing' : '';
  if (v == null) return `<td class="empty${on}" ${at} title="اضغط لإدخال النقطة">—</td>`;
  return `<td class="${v === 0 ? 'zero' : v < PASS_MARK ? 'lo' : v >= 14 ? 'hi' : ''}${on}" ${at} title="اضغط لتغيير النقطة">${v.toFixed(2)}</td>`;
}

function table(c: ViewClass, sort: TableSort, edit?: CellEdit | null, canUndo = false): string {
  const entriesOf = (s: ViewStudent, fard: boolean) => c.exams.filter((e) => e.isFard === fard).map((e) => s.entries[e.col]);
  const scoreOf = (s: ViewStudent) => globalScore(entriesOf(s, true), entriesOf(s, false));
  const avgOf = (s: ViewStudent) => scoreOf(s).value;
  const key = (s: ViewStudent): number | string | null => {
    if (sort.key === 'num') return s.num;
    if (sort.key === 'name') return s.name;
    if (sort.key === 'avg') return avgOf(s);
    const e = s.entries[sort.key];
    return e?.absent ? null : e?.value ?? null;
  };
  const rows = [...c.students].sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    if (ka == null && kb == null) return a.num - b.num;
    if (ka == null) return 1; // empty cells always last
    if (kb == null) return -1;
    const d = typeof ka === 'string' ? ka.localeCompare(kb as string, 'ar') : ka - (kb as number);
    return d * sort.dir || a.num - b.num;
  });
  const th = (k: string, label: string, cls = '') => {
    const on = sort.key === k;
    return `<th class="${cls}" aria-sort="${on ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}"><button data-stats-sort="${esc(k)}">${esc(label)}<span class="st-arrow">${on ? (sort.dir === 1 ? '▲' : '▼') : '↕'}</span></button></th>`;
  };
  const head = `<tr>${th('num', '#')}${th('name', 'الاسم', 'name')}${c.exams.map((e) => th(e.col, e.short)).join('')}${th('avg', 'المعدل')}</tr>`;
  const body = rows
    .map((s) => {
      const { value: a, partial } = scoreOf(s);
      return `<tr><td class="n">${s.num}</td><td class="name">${esc(s.name)}</td>${c.exams
        .map((e) => cell(s.entries[e.col], e.col, s.row, edit?.row === s.row && edit.col === e.col ? edit : undefined))
        .join('')}<td class="avg ${a == null ? 'empty' : partial ? 'tmp' : a === 0 ? 'zero' : a < PASS_MARK ? 'lo' : a >= 14 ? 'hi' : ''}"${partial ? ' title="مؤقت: تنقص الأنشطة أو الفروض"' : ''}>${f2(a)}</td></tr>`;
    })
    .join('');
  return `<div class="st-tools">
    <button type="button" class="btn ghost" data-stats-calc>🧮 حساب</button>
    <button type="button" class="btn ghost" data-stats-undo ${canUndo ? '' : 'disabled'}>↶ تراجع</button>
  </div>
  <p class="st-sub st-edit-hint">اضغط على أي نقطة لتغييرها</p>
  <div class="st-table-wrap"><table class="st-table"><thead>${head}</thead><tbody>${body}</tbody></table></div>
  <p class="st-legend"><span class="zero">0</span><span class="lo">أقل من 10</span><span class="hi">14 فما فوق</span><span class="empty">— بدون نقطة</span><span class="tmp">معدل مؤقت (تنقص الأنشطة أو الفروض)</span></p>
  <p class="st-sub st-formula">المعدل = (معدل الفروض × 3 + الأنشطة) ÷ 4</p>`;
}

// ---------- «🧮 حساب»: fill a column from others ----------
const FN_LABEL = { avg: 'المعدل', max: 'أعلى نقطة', add: 'زيادة نقط' } as const;

/** What to compute (choices). */
export function calcFormHtml(c: ViewClass, s: CalcSpec, pointsText: string): string {
  const opt = (attr: string, on: boolean, label: string) => `<button type="button" class="${on ? 'active' : ''}" aria-pressed="${on}" ${attr}>${esc(label)}</button>`;
  return `<div class="calc-row"><span>الحساب</span><div class="st-order-opts">${(['avg', 'max', 'add'] as const).map((f) => opt(`data-calc-fn="${f}"`, s.fn === f, FN_LABEL[f])).join('')}</div></div>
  <div class="calc-row"><span>من</span><div class="st-order-opts">${c.exams.map((e) => opt(`data-calc-src="${esc(e.col)}"`, s.src.includes(e.col), e.short)).join('')}</div></div>
  ${s.fn === 'add' ? `<label class="calc-row"><span>عدد النقط</span><input id="calcPoints" inputmode="decimal" autocomplete="off" dir="ltr" value="${esc(pointsText)}" placeholder="1" /></label>` : ''}
  <div class="calc-row"><span>النتيجة في</span><div class="st-order-opts">${c.exams.map((e) => opt(`data-calc-dst="${esc(e.col)}"`, s.dst === e.col, e.short)).join('')}</div></div>
  <label class="calc-check"><input type="checkbox" id="calcOverwrite" ${s.overwrite ? 'checked' : ''} /> استبدال النقط الموجودة في هذا العمود</label>`;
}

/** Every student's result, before anything is written. */
export function calcPreviewHtml(c: ViewClass, s: CalcSpec): { html: string; writes: number } {
  if (!calcReady(s))
    return { html: `<p class="st-sub">${s.fn === 'add' ? 'اختر الفرض واكتب عدد النقط' : 'اختر فرضين على الأقل'}</p>`, writes: 0 };
  const name = (col: string) => esc(c.exams.find((e) => e.col === col)?.short ?? col);
  const formula =
    s.fn === 'avg' ? `(${s.src.map(name).join(' + ')}) ÷ ${s.src.length}` : s.fn === 'max' ? `الأعلى بين ${s.src.map(name).join(' و ')}` : `${name(s.src[0])} + ${s.points}`;
  const rows = calcColumn(
    c.students.map((st) => ({ row: st.row, score: (col: string) => (st.entries[col]?.absent ? null : st.entries[col]?.value ?? null) })),
    s,
  );
  const n = (k: string) => rows.filter((r) => r.status === k).length;
  const writes = n('write') + n('replace');
  const parts = [
    `ستُكتب ${num(writes)}`,
    n('replace') ? `منها ${num(n('replace'))} تستبدل نقطة موجودة` : '',
    n('kept') ? `${num(n('kept'))} عندهم نقطة ولن تتغير` : '',
    n('same') ? `${num(n('same'))} بنفس النتيجة` : '',
    n('missing') ? `${num(n('missing'))} بدون نتيجة (تنقصهم نقطة)` : '',
  ].filter(Boolean);
  const list = rows
    .map((r, i) => {
      const st = c.students[i];
      const res =
        r.status === 'missing'
          ? '<em>تنقص نقطة</em>'
          : r.status === 'write'
            ? `<b>${num(f2(r.value))}</b>`
            : r.status === 'replace'
              ? `${num(`<s>${f2(r.old)}</s>`)} ← <b>${num(f2(r.value))}</b>`
              : `<em>${r.status === 'same' ? 'نفس النقطة' : 'تبقى'} ${num(f2(r.old))}</em>`;
      return `<li class="${r.status}"><span class="n">${num(st.num)}</span><span class="calc-name">${esc(st.name)}</span><span>${res}</span></li>`;
    })
    .join('');
  return { html: `<p class="calc-formula">${name(s.dst)} = ${formula}</p><p class="st-sub">${parts.join(' · ')}</p><ol class="calc-list">${list}</ol>`, writes };
}

export function detailsHtml(c: ViewClass, col: string, sort: TableSort, edit?: CellEdit | null, canUndo = false): string {
  const exam = c.exams.find((e) => e.col === col) ?? c.exams[0];
  const s = c.summary.exams[exam.col];
  const missing = c.students.filter((st) => {
    const e = st.entries[exam.col];
    return !e?.absent && (e?.value ?? null) == null;
  });
  const scored = c.students
    .map((st) => ({ st, v: st.entries[exam.col]?.absent ? null : st.entries[exam.col]?.value ?? null }))
    .filter((x): x is { st: ViewStudent; v: number } => x.v != null);
  const top = [...scored].sort((a, b) => b.v - a.v || a.st.num - b.st.num).slice(0, 5);
  const under = scored.filter((x) => x.v < PASS_MARK).sort((a, b) => a.v - b.v || a.st.num - b.st.num);
  const li = (x: { st: ViewStudent; v: number }) => `<li><span>${esc(x.st.name)}</span><b class="${x.v < PASS_MARK ? 'lo' : x.v >= 14 ? 'hi' : ''}">${num(x.v.toFixed(2))}</b></li>`;
  const lv = level(s.pct);

  return `<div class="st-page">
    <header class="st-head">
      <button class="btn ghost st-back" data-stats-back>→ رجوع</button>
      <div><h2>${esc(c.name)}</h2><span class="st-sub">${esc(c.subject)} · ${num(c.students.length)} تلميذ</span></div>
      ${doneButton(c)}
    </header>
    <nav class="st-seg" role="tablist">${c.exams
      .map((e) => `<button role="tab" aria-selected="${e.col === exam.col}" class="${e.col === exam.col ? 'active' : ''}" data-stats-exam="${e.col}" title="${esc(e.label)}">${esc(e.short)}</button>`)
      .join('')}</nav>

    <section class="st-card st-progress ${lv}">
      <div class="st-rates">
        <div class="st-rate">
          <div class="st-big"><b>${lv === 'full' ? '✓ ' : ''}${num(pctLabel(s.pct) + '%')}</b><span>نسبة التقدم</span></div>
          <div class="st-track big" role="progressbar" aria-label="نسبة التقدم" aria-valuenow="${pctLabel(s.pct)}" aria-valuemin="0" aria-valuemax="100"><span style="width:${s.pct}%"></span></div>
          <p class="st-sub">${num(`${s.done}/${s.total}`)} مُدخل${s.absent ? ` (منهم ${num(s.absent)} غائب)` : ''} · ${missing.length ? `بقي ${num(missing.length)}` : 'الكل مُدخل ✓'}</p>
        </div>
        ${successRate(s)}
      </div>
      ${
        missing.length
          ? `<h3>بدون نقطة — اضغط لإدخال نقطته</h3><div class="st-missing">${missing
              .map((st) => `<button data-stats-missing="${st.row}"><span class="n">${num(st.num)}</span>${esc(st.name)}</button>`)
              .join('')}</div>`
          : ''
      }
    </section>

    ${tiles(c, exam.col)}

    <section class="st-card">
      <h3>توزيع النقط</h3>
      ${s.scored ? distribution(c, exam.col) : `<p class="st-sub">لا توجد نقط بعد في ${esc(exam.short)}</p>`}
    </section>

    <div class="st-two">
      <section class="st-card"><h3>أفضل 5</h3>${top.length ? `<ol class="st-list">${top.map(li).join('')}</ol>` : '<p class="st-sub">—</p>'}</section>
      <section class="st-card"><h3>أقل من 10 ${under.length ? `(${num(under.length)})` : ''}</h3>${under.length ? `<ol class="st-list">${under.map(li).join('')}</ol>` : `<p class="st-sub">${s.scored ? 'لا أحد ✓' : '—'}</p>`}</section>
    </div>

    <h3 class="st-section">كل الفروض</h3>
    <section class="st-card"><h3>تطور معدل القسم</h3>${progression(c)}</section>
    <section class="st-card st-card-table"><h3>النقط حسب التلميذ</h3>${table(c, sort, edit, canUndo)}</section>
  </div>`;
}
