import { parseMassar, exportMassar, type MassarFile, type Student } from './xlsx/massar';
import { normalizeArabic } from './text/normalize';
import { NameIndex, type MatchResult } from './match/names';
import { parseScore, extractTrailingScore, type Extracted } from './score/darija';
import { idbGet, idbSet } from './store';
import { canWriteFiles, pickFiles, openedFromDrop, ensureWritable, readHandle, writeHandle, sameBytes, writeErrorMessage, type Opened } from './fileAccess';
import { Recognizer, type FinalResult } from './voice/recognizer';
import { interpret, interpretOne, SURE_MATCH } from './voice/interpret';
import { chatterReason, fractionOnly, Stabilizer } from './voice/noise';
import { checkScore } from './score/validate';
import { parseStudentRef } from './match/studentRef';
import { searchAll, type Hit } from './match/globalSearch';
import { matchCommand, endsWithRestart, COMMAND_WORDS, type Command } from './voice/commands';
import qrcode from 'qrcode-generator';
import { classSummary, globalSummary, type Entry } from './stats';
import { calcColumn, calcReady, type CalcSpec } from './calc';
import { overviewHtml, detailsHtml, calcFormHtml, calcPreviewHtml, type ViewClass, type TableSort } from './statsView';
import { SyncEngine, stampTimes, effective, DONE, type SyncHost, type Conflict, type Pick } from './sync/engine';
import { conflictsHtml, defaultPicks, type Choice } from './sync/conflictView';
import { watchForUpdate } from './update';
import { newLink, linkUrl, parseLink, type LinkInfo } from './sync/crypto';
import { firebaseConfig } from './sync/config';
import { isSessionFileName, sessionFileName, packSession, unpackSession, sameClass, mergeEdits, pruneEdits, type SessionClass, type Edits } from './session';

// ---------- state ----------

interface ClassState {
  id: string; // file name
  fileName: string;
  bytes: Uint8Array;
  parsed: MassarFile;
  edits: Edits;
  dirty: boolean; // edits since last export
  aliases?: Record<string, number>; // learned misheard name → student row
  handle?: FileSystemFileHandle; // the original file on disk (Chrome/Edge on a computer) → save overwrites it
  lastSaved?: Uint8Array; // what we last wrote there (to detect changes made outside the app)
  times?: Record<string, number>; // when each cell last changed, linked or not (decides which device is newer)
  done?: boolean; // marked «منتهٍ» in the dashboard: the teacher is satisfied with the scores
}
interface UndoEntry {
  classId: string;
  ref: string;
  prev: number | null | undefined; // undefined = cell had no edit before
  batch?: string; // changed together («🧮 حساب»): undone together
}

const S = {
  classes: [] as ClassState[],
  activeId: '',
  examCol: 'G',
  undo: [] as UndoEntry[],
  selRow: null as number | null, // currently targeted student row
  candidates: [] as Student[],
  candIdx: 0,
  showMissing: false,
  inline: null as Extracted | null, // score typed at the end of the search box
  live: null as MatchResult<Student> | null, // match for what's in the search box
  candTouched: false, // user moved through the dropdown with arrows = explicit choice
  pick: null as { options: Student[]; more: number; ex: Extracted | null; voice?: boolean; nameText?: string } | null,
  teach: null as { nameText: string; ex: Extracted | null } | null, // unknown spoken name waiting for a click // open disambiguation
  voiceTarget: null as Student | null, // named (or clicked) without a score: a bare spoken score goes here
  voiceTargetScore: 1, // how sure that name match was
  lastVoice: null as { classId: string; examCol: string; student: Student; value: number; at: number } | null, // for «ونص» corrections
  lastHandled: null as { text: string; at: number } | null, // de-duplicates stable-partial vs final
  ptt: readPref('ptt') === '1', // push-to-talk mode
  showVoice: readPref('showVoice') === '1', // 📝 panel with what was heard + voice commands (hidden by default)
  /** «الإحصائيات» screen: null = closed; classId null = overview, else that class's details */
  stats: null as { classId: string | null; col: string; sort: TableSort } | null,
  statsOrder: readPref('statsOrder') || '', // overview card order: exam col / 'all' / 'name' ('' = the exam being entered)
  voiceDebug: readPref('voiceDebug') === '1' || /[?&]debug\b/.test(location.search), // 🐞 raw engine events on screen
  showAll: false, // false = students who already have a score (this exam) are hidden and can't be called by voice
  typeScore: readPref('typeScore') !== '0', // say the name, type the score on the number pad (default)
  pad: null as { classId: string; examCol: string; student: Student; text: string; paused: boolean; stats?: boolean; fresh?: boolean } | null, // stats: a cell of the dashboard table; fresh: the first digit replaces the old score
  found: null as { classId: string; col: string; row: number } | null, // opened from 🔎: shown (while selected) even if already scored
  pending: null as Pending | null, // voice entry waiting for auto-commit / confirmation
  heard: [] as { text: string; outcome: string; cls: string }[], // recent utterances (newest first)
};

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const el = {
  tabs: $('tabs'),
  fileInput: $<HTMLInputElement>('fileInput'),
  openBtn: $('openBtn'),
  syncBtn: $<HTMLButtonElement>('syncBtn'),
  statsBtn: $<HTMLButtonElement>('statsBtn'),
  calcDlg: $<HTMLDialogElement>('calcDlg'),
  calcTitle: $('calcTitle'),
  calcClose: $<HTMLButtonElement>('calcClose'),
  calcForm: $('calcForm'),
  calcOut: $('calcOut'),
  calcApply: $<HTMLButtonElement>('calcApply'),
  conflictDlg: $<HTMLDialogElement>('conflictDlg'),
  conflictBody: $('conflictBody'),
  conflictApply: $<HTMLButtonElement>('conflictApply'),
  findBtn: $<HTMLButtonElement>('findBtn'),
  findDlg: $<HTMLDialogElement>('findDlg'),
  findInput: $<HTMLInputElement>('findInput'),
  findMic: $<HTMLButtonElement>('findMic'),
  findClose: $<HTMLButtonElement>('findClose'),
  findHint: $('findHint'),
  findList: $('findList'),
  stats: $('stats'),
  syncDlg: $<HTMLDialogElement>('syncDlg'),
  syncBody: $('syncBody'),
  drop: $('drop'),
  workspace: $('workspace'),
  meta: $('meta'),
  examPicker: $('examPicker'),
  undoBtn: $<HTMLButtonElement>('undoBtn'),
  exportBtn: $<HTMLButtonElement>('exportBtn'),
  saveAllBtn: $<HTMLButtonElement>('saveAllBtn'),
  progressBar: $('progressBar'),
  progressText: $('progressText'),
  missingToggle: $<HTMLButtonElement>('missingToggle'),
  doneToggle: $<HTMLButtonElement>('doneToggle'),
  missing: $('missing'),
  entry: $<HTMLFormElement>('entry'),
  search: $<HTMLInputElement>('search'),
  candidates: $('candidates'),
  score: $<HTMLInputElement>('score'),
  preview: $('preview'),
  pick: $('pick'),
  pending: $('pending'),
  teach: $('teach'),
  pad: $('pad'),
  typeBtn: $<HTMLButtonElement>('typeBtn'),
  micBtn: $<HTMLButtonElement>('micBtn'),
  pttBtn: $<HTMLButtonElement>('pttBtn'),
  restartBtn: $<HTMLButtonElement>('restartBtn'),
  voiceBtn: $<HTMLButtonElement>('voiceBtn'),
  debugBtn: $<HTMLButtonElement>('debugBtn'),
  voiceDebug: $('voiceDebug'),
  voice: $('voice'),
  interim: $('interim'),
  lastHeard: $('lastHeard'),
  heardLog: $('heardLog'),
  thead: document.querySelector('#table thead') as HTMLElement,
  tbody: document.querySelector('#table tbody') as HTMLElement,
  confirm: $<HTMLDialogElement>('confirm'),
  confirmText: $('confirmText'),
  toast: $('toast'),
};

const active = () => S.classes.find((c) => c.id === S.activeId);
const fmt = (v: number | null | undefined) => (v == null ? '' : v.toFixed(2));
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

function current(c: ClassState, st: Student, col: string): number | null {
  const ref = col + st.row;
  return ref in c.edits ? c.edits[ref] : st.scores[col];
}

/** Already has a score in the selected exam → hidden and closed to voice (unless «إظهار الكل»). */
function isDone(c: ClassState, st: Student): boolean {
  return !S.showAll && current(c, st, S.examCol) !== null;
}

// ---------- per-device preferences (localStorage may be unavailable) ----------
function readPref(key: string): string | null {
  try {
    return localStorage.getItem('massar-voice:' + key);
  } catch {
    return null;
  }
}
function writePref(key: string, value: string) {
  try {
    localStorage.setItem('massar-voice:' + key, value);
  } catch {
    /* private mode */
  }
}

// ---------- persistence ----------
let saveTimer: number | undefined;
function save() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    idbSet('session', {
      classes: S.classes.map(({ id, fileName, bytes, edits, dirty, aliases, handle, lastSaved, times, done }) => ({
        id, fileName, bytes, edits, dirty, aliases, handle, lastSaved, times, done, // file handles survive in IndexedDB
      })),
      activeId: S.activeId,
      examCol: S.examCol,
      undo: S.undo.slice(-200),
    }).catch((e) => toast('تعذر الحفظ التلقائي: ' + e, true));
  }, 250);
}

async function restore() {
  const data = await idbGet<any>('session').catch(() => undefined);
  if (!data?.classes?.length) return;
  for (const c of data.classes) {
    try {
      S.classes.push({ ...c, parsed: await parseMassar(c.bytes) });
    } catch (e) {
      console.error('restore failed for', c.fileName, e);
    }
  }
  S.activeId = S.classes.some((c) => c.id === data.activeId) ? data.activeId : S.classes[0]?.id ?? '';
  S.examCol = data.examCol ?? 'G';
  S.undo = data.undo ?? [];
}

// ---------- file loading ----------
async function addFiles(files: FileList | File[] | Opened[]) {
  const list: Opened[] = Array.from(files as ArrayLike<File | Opened>).map((x) => (x instanceof File ? { file: x } : x));
  for (const { file: f, handle } of list) {
    if (isSessionFileName(f.name)) {
      await importSession(f);
      continue;
    }
    if (!f.name.toLowerCase().endsWith('.xlsx')) {
      toast(`${f.name}: ليس ملف xlsx ولا ملف جلسة`, true);
      continue;
    }
    const bytes = new Uint8Array(await f.arrayBuffer());
    let parsed: MassarFile;
    try {
      parsed = await parseMassar(bytes);
    } catch (e: any) {
      toast(`${f.name}: ${e.message ?? e}`, true);
      continue;
    }
    // same class already open (by name, or e.g. received from the phone under another name)?
    const same = S.classes.find((c) => c.id === f.name && sameClass(c.parsed, parsed)) ?? S.classes.find((c) => sameClass(c.parsed, parsed));
    const existing = same ?? S.classes.find((c) => c.id === f.name);
    let id = f.name;
    if (same) {
      // reopened (e.g. to allow saving into the original file, or after scores came from the phone):
      // keep the entered scores, link to this file
      const edits = pruneEdits(parsed, same.edits);
      const n = Object.keys(edits).length;
      // a score that differs only because this file differs was not "entered" at the old time
      const now = { ...same, parsed, edits };
      const times = Object.fromEntries(Object.entries(same.times ?? {}).filter(([ref]) => effective(same, ref) === effective(now, ref)));
      Object.assign(same, { times });
      Object.assign(same, { fileName: f.name, bytes, parsed, edits, dirty: n > 0, handle: handle ?? same.handle, lastSaved: undefined });
      id = same.id;
      if (n) toast(`${f.name}: رُبط بالملف — النقط المُدخلة محفوظة (${n})`);
    } else if (existing) {
      if (Object.keys(existing.edits).length && !(await ask(`${f.name} مفتوح وفيه تعديلات غير مصدّرة. استبداله وحذف التعديلات؟`))) continue;
      sync?.forget(existing); // another class under the same file name
      Object.assign(existing, { bytes, parsed, edits: {}, times: undefined, done: undefined, dirty: false, handle, lastSaved: undefined });
      S.undo = S.undo.filter((u) => u.classId !== f.name);
    } else {
      S.classes.push({ id: f.name, fileName: f.name, bytes, parsed, edits: {}, dirty: false, handle });
    }
    S.activeId = id;
    const opened = S.classes.find((x) => x.id === id)!;
    warnCommandCollisions(opened);
    void syncOpened(opened);
  }
  S.selRow = null;
  save();
  render();
}

async function closeClass(id: string) {
  const c = S.classes.find((x) => x.id === id);
  if (!c) return;
  if (c.dirty && !(await ask(`${c.parsed.className || c.fileName}: تعديلات غير مصدّرة. إغلاق على أي حال؟`))) return;
  S.classes = S.classes.filter((x) => x.id !== id);
  S.undo = S.undo.filter((u) => u.classId !== id);
  if (S.activeId === id) S.activeId = S.classes[0]?.id ?? '';
  sync?.forget(c);
  if (sync) void sync.keyOf(c).then(ignoreClass); // don't download it again from the other device
  save();
  render();
}

/** These cells were changed here: remember when (even with no link), and send them if linked. */
function cellsChanged(c: ClassState, refs: string[]) {
  if (sync) sync.localChange(c, refs);
  else stampTimes(c, refs, Date.now());
}

/** A file was opened: compare all of it with the linked devices, not only what was typed here. */
async function syncOpened(c: ClassState) {
  const s = sync;
  if (!s) return;
  const key = await s.keyOf(c);
  if (s !== sync) return;
  unignoreClass(key);
  setClassMerged(key, false);
  await s.classAdded(c);
  await s.recheck(c);
}

// ---------- commit / undo ----------
async function commit(st: Student, value: number | null, preConfirmed = false): Promise<boolean> {
  const c = active()!;
  const col = S.examCol;
  const ref = col + st.row;
  const old = current(c, st, col);
  if (old === value) {
    toast(`${st.name}: نفس النقطة (${fmt(value)})`);
    return true;
  }
  if (old !== null && !preConfirmed && !(await ask(`${st.name}<br><span class="mono">${fmt(old)} ← ${fmt(value)}</span><br>استبدال النقطة الموجودة؟`)))
    return false;
  S.undo.push({ classId: c.id, ref, prev: ref in c.edits ? c.edits[ref] : undefined });
  setEdit(c, st, col, value);
  toast(`✓ ${st.name} → ${fmt(value)}`);
  return true;
}

function setEdit(c: ClassState, st: Student, col: string, value: number | null | undefined) {
  const ref = col + st.row;
  if (value === undefined || value === st.scores[col]) delete c.edits[ref];
  else c.edits[ref] = value;
  c.dirty = true;
  cellsChanged(c, [ref]);
  S.selRow = st.row;
  save();
  render();
  scrollToRow(st.row);
}

/** Write several cells of a class at once, without moving the page (dashboard edits, «🧮 حساب», undo). */
function writeCells(c: ClassState, cells: { ref: string; value: number | null | undefined }[]) {
  for (const { ref, value } of cells) {
    const row = +ref.replace(/^[A-Z]+/, '');
    const col = ref.replace(/\d+$/, '');
    if (value === undefined || value === c.parsed.students.find((s) => s.row === row)?.scores[col]) delete c.edits[ref];
    else c.edits[ref] = value;
  }
  c.dirty = true;
  cellsChanged(c, cells.map((x) => x.ref));
  save();
  render();
}

/** Undo of a whole «🧮 حساب», or of any change while the dashboard is open (stays on the dashboard). */
function undoCells(u: UndoEntry): void {
  const list = [u];
  while (u.batch && S.undo.at(-1)?.batch === u.batch) list.push(S.undo.pop()!);
  const c = S.classes.find((x) => x.id === u.classId);
  if (!c) return undo();
  writeCells(c, list.map((x) => ({ ref: x.ref, value: x.prev })));
  const st = c.parsed.students.find((s) => u.ref.replace(/^[A-Z]+/, '') === String(s.row));
  const what = list.length > 1 ? `${list.length} نقطة` : `${st?.name ?? ''} → ${(st && fmt(current(c, st, u.ref.replace(/\d+$/, '')))) || 'فارغ'}`;
  toast(`↶ ${c.parsed.className}: ${what}`);
}

function undo(): void {
  const u = S.undo.pop();
  if (!u) return toast('لا شيء للتراجع');
  if (u.batch || S.stats) return undoCells(u);
  const c = S.classes.find((x) => x.id === u.classId);
  const row = +u.ref.replace(/^[A-Z]+/, '');
  const col = u.ref.replace(/\d+$/, '');
  const st = c?.parsed.students.find((s) => s.row === row);
  if (!c || !st) return undo();
  S.activeId = c.id;
  S.examCol = col;
  setEdit(c, st, col, u.prev);
  toast(`↶ ${st.name} → ${fmt(current(c, st, col)) || 'فارغ'}`);
}

// ---------- voice: write immediately; only an overwrite waits for confirmation ----------
interface Pending {
  classId: string;
  examCol: string;
  student: Student;
  value: number;
  old: number | null;
  needsConfirm: boolean; // only overwrites and unsure name matches wait
  unsure: boolean; // the name was only a weak match (noise?) → «واخا؟»
  heard: string; // what was said, for the log
  timer?: number;
}

function startPending(st: Student, value: number, unsure = false) {
  const c = active()!;
  flushPending();
  S.voiceTarget = null;
  selectStudent(st, false);
  el.search.value = '';
  const old = current(c, st, S.examCol);
  if (old === value) {
    logHeard(`${st.name}: نفس النقطة ${fmt(value)}`, 'muted');
    toast(`${st.name}: نفس النقطة (${fmt(value)})`);
    return;
  }
  const needsConfirm = old !== null || unsure;
  S.pending = { classId: c.id, examCol: S.examCol, student: st, value, old, needsConfirm, unsure, heard: el.lastHeard.textContent || '' };
  if (!needsConfirm) commitPending(); // empty cell + sure name → write right away (undo with ↶ / Ctrl+Z)
  else renderPending(); // existing score or doubtful name → ask first
}

async function commitPending() {
  const p = S.pending;
  if (!p) return;
  clearTimeout(p.timer);
  S.pending = null;
  renderPending();
  // the user may have switched tab/exam before confirming: write where it was heard
  if (S.activeId !== p.classId || S.examCol !== p.examCol) {
    S.activeId = p.classId;
    S.examCol = p.examCol;
    render();
  }
  if (await commit(p.student, p.value, true)) {
    logHeard(`${p.student.name} → ${fmt(p.value)}`, 'ok', p.heard);
    S.lastVoice = { classId: p.classId, examCol: p.examCol, student: p.student, value: p.value, at: Date.now() };
  }
}

function cancelPending(reason = 'أُلغي') {
  const p = S.pending;
  if (!p) return;
  clearTimeout(p.timer);
  S.pending = null;
  renderPending();
  logHeard(`${p.student.name} → ${fmt(p.value)} (${reason})`, 'muted', p.heard);
  toast(`✕ ${reason}: ${p.student.name}`);
}

/** A new utterance arrived: an unconfirmed overwrite is dropped. */
function flushPending() {
  const p = S.pending;
  if (!p) return;
  if (p.needsConfirm) cancelPending('لم يُؤكَّد');
  else commitPending();
}

function renderPending() {
  const p = S.pending;
  if (!p) {
    el.pending.hidden = true;
    el.pending.innerHTML = '';
    return;
  }
  el.pending.hidden = false;
  el.pending.className = 'pending confirm';
  const question = p.unsure
    ? `هل تقصد <b>${esc(p.student.name)}</b>؟ <span class="mono">${p.old !== null ? `${fmt(p.old)} ← ` : ''}<b>${fmt(p.value)}</b></span> <span class="muted">(قل واخا أو لا)</span>`
    : `استبدال؟ <b>${esc(p.student.name)}</b> <span class="mono">${fmt(p.old)} ← <b>${fmt(p.value)}</b></span>`;
  el.pending.innerHTML =
    `<span>${question}</span>` +
    `<button type="button" class="btn primary small" data-act="ok">تأكيد ↵</button>` +
    `<button type="button" class="btn ghost small" data-act="cancel">إلغاء Esc</button>`;
}

/** Student (and maybe score) resolved from speech. `matchScore` < SURE_MATCH → ask before writing. */
function applyVoiceEntry(st: Student, ex: Extracted | null, matchScore = 1) {
  const cDone = active();
  if (cDone && isDone(cDone, st) && !(S.pad && S.pad.student.row === st.row)) {
    // never fall back to another student: say so and leave everything as it is
    logHeard(`${st.name} عنده نقطة (${fmt(current(cDone, st, S.examCol))}) — «إظهار الكل» للتعديل`, 'warn');
    return toast(`${st.name}: عنده نقطة — اضغط «إظهار الكل» لتعديلها`, true);
  }
  if (S.typeScore) {
    // «name by voice, score by hand»: whatever else was heard, just open the number pad
    flushPending();
    if (S.pad?.text) return logHeard(`تجاهلت «${st.name}» — أكمل كتابة النقطة`, 'muted');
    if (S.pad?.student.row !== st.row) logHeard(`${st.name} — اكتب النقطة`, 'ok');
    return openPad(st);
  }
  if (!ex) {
    S.voiceTarget = st;
    S.voiceTargetScore = matchScore;
    selectStudent(st, false);
    el.search.value = '';
    logHeard(`${st.name} — قل النقطة`, 'muted');
    return;
  }
  if (!ex.score.ok) {
    selectStudent(st, false);
    el.search.value = '';
    logHeard(`${st.name}: ${ex.score.error}`, 'err');
    toast(`${st.name}: ${ex.score.error}`, true);
    return;
  }
  startPending(st, ex.score.value, matchScore < SURE_MATCH);
}

function handleUtterance(alternatives: string[], confidence = 0) {
  const c = active();
  if (!c) return;
  el.interim.textContent = '';
  liveRow = null;
  el.tbody.querySelector('tr.live')?.classList.remove('live');
  stabilizer.reset();
  const first = alternatives[0] ?? '';
  // the same phrase already handled from the stable partial text (see stabilizer)
  if (S.lastHandled && Date.now() - S.lastHandled.at < 4000 && normalizeArabic(first) === S.lastHandled.text) return;
  S.lastHandled = { text: normalizeArabic(first), at: Date.now() };

  // «… عاود»: restart even when it ends a long phrase of background chatter
  if (endsWithRestart(first)) {
    el.lastHeard.textContent = first;
    return restartListening('↻ من جديد');
  }
  // A command only counts when it is the WHOLE utterance (first reading),
  // or when the first reading means nothing else and another reading is a command.
  const cmd0 = matchCommand(alternatives[0] ?? '', { pickOpen: !!S.pick });
  if (cmd0) {
    el.lastHeard.textContent = alternatives[0];
    return runCommand(cmd0);
  }
  // «ونص» / «و ربع» / «لا ربع» alone right after an entry: Chrome cut it off → fix the last score
  const delta = fractionOnly(first);
  if (delta !== null && S.lastVoice && Date.now() - S.lastVoice.at < 6000) {
    el.lastHeard.textContent = first;
    return void correctLastVoice(delta);
  }
  // background chatter: long sentences / very low confidence → ignore quietly
  const noise = chatterReason(first, confidence);
  if (noise) {
    el.lastHeard.textContent = first;
    return logHeard(noise, 'muted');
  }
  const r = interpret(alternatives, nameIndex(c), { awaitingScore: !!S.voiceTarget });
  if (r.kind === 'unknown') {
    for (const a of alternatives.slice(1)) {
      const cmd = matchCommand(a, { pickOpen: !!S.pick });
      if (cmd) {
        el.lastHeard.textContent = a;
        return runCommand(cmd);
      }
    }
  }
  const heard = r.heard || alternatives[0] || '';
  el.lastHeard.textContent = heard;
  if (r.kind !== 'scoreOnly') closePick(); // a new name abandons an open choice
  closeTeach();

  switch (r.kind) {
    case 'entry':
      return applyVoiceEntry(r.student, r.ex, r.matchScore);
    case 'student':
      flushPending();
      return applyVoiceEntry(r.student, null, r.matchScore);
    case 'scoreOnly': {
      if (S.typeScore) return logHeard(S.pad ? 'اكتب النقطة بلوحة الأرقام' : 'قل اسم التلميذ', 'muted');
      // "خمسطاش" right after a name, or to answer an open picker later
      const st = S.voiceTarget;
      if (S.pick || !st) {
        logHeard(`لمن هذه النقطة؟`, 'err');
        return toast('قل اسم التلميذ', true);
      }
      return applyVoiceEntry(st, r.ex, S.voiceTargetScore);
    }
    case 'pick': {
      flushPending();
      const open = r.options.filter((st) => !isDone(c, st));
      if (!open.length) {
        logHeard(`${r.options.map((st) => st.name).join(' / ')}: عندهم نقط — «إظهار الكل» للتعديل`, 'warn');
        return toast('كل هؤلاء عندهم نقط — اضغط «إظهار الكل» لتعديلها', true);
      }
      if (open.length === 1 && !r.more) return applyVoiceEntry(open[0], r.ex, SURE_MATCH); // the twin still to do
      openPick(open, r.more, r.ex, true, r.nameText);
      return logHeard(`أسماء متقاربة — اختر`, 'warn');
    }
    case 'unknown':
      // only something that looked like an entry (it had a score) asks to be taught;
      // other unknown words are usually people talking nearby → just log them
      if (r.nameText && r.ex) {
        logHeard(r.reason, 'err');
        return openTeach(r.nameText, r.ex);
      }
      // name-only mode: a short unknown phrase is probably a misheard name → tap the student once
      if (S.typeScore && r.nameText && r.nameText.split(/\s+/).length <= 4) {
        logHeard(r.reason, 'err');
        return openTeach(r.nameText, null);
      }
      return logHeard(r.reason, 'muted');
  }
}

/** «ونص» after «… خمسطاش»: add the fraction to the entry just written by voice. */
async function correctLastVoice(delta: number) {
  const lv = S.lastVoice!;
  const value = lv.value + delta;
  const check = checkScore(value);
  if (!check.ok) return logHeard(check.error, 'err');
  if (S.activeId !== lv.classId || S.examCol !== lv.examCol) {
    S.activeId = lv.classId;
    S.examCol = lv.examCol;
    render();
  }
  if (await commit(lv.student, value, true)) {
    S.lastVoice = { ...lv, value, at: Date.now() };
    logHeard(`${lv.student.name} → ${fmt(value)} (تصحيح)`, 'ok');
  }
}

// ---------- number pad: the name comes by voice, the score is typed ----------
/** Open the pad for a student (replaces an open one). Listening goes on until the first key. */
function openPad(st: Student, initial = '') {
  const c = active();
  if (!c) return;
  const p0 = S.pad;
  // already typing a score: a name heard now (late final result, people nearby) changes nothing
  if (p0 && p0.text && !initial) return;
  if (p0 && p0.student.row === st.row && p0.classId === c.id && p0.examCol === S.examCol && !initial) return; // same student
  S.pad = { classId: c.id, examCol: S.examCol, student: st, text: initial, paused: !!p0?.paused };
  S.voiceTarget = null;
  if (initial) pausePadListening();
  if (!usePad()) {
    // computer: no pad — the student's cell in the table becomes the input (keyboard / numpad, Enter saves)
    selectStudent(st, false);
    el.search.value = '';
    el.score.value = '';
    updatePreview();
    return;
  }
  selectStudent(st, false);
  el.search.value = '';
  (document.activeElement as HTMLElement | null)?.blur?.(); // keys go to the pad, not to a text box
  renderPad();
  scrollToRow(st.row);
}

/** Phones and tablets get the on-screen pad; a computer types into the score box. */
const coarseQuery = window.matchMedia('(pointer: coarse)');
function usePad(): boolean {
  return coarseQuery.matches || phoneQuery.matches;
}

function closePad(resume = true) {
  const p = S.pad;
  if (!p) return;
  S.pad = null;
  renderPad();
  if (p.stats) return S.stats ? renderStats() : undefined;
  if (!usePad()) renderTable(); // the cell goes back to showing the score
  if (p.paused && resume && recognizer && !S.ptt) {
    void recognizer.start(); // listen again for the next name
    renderMic(true);
  }
}

/** First key pressed: stop listening so nothing said around you can change the student now. */
function pausePadListening() {
  const p = S.pad;
  if (!p || p.paused) return;
  if (recognizer?.listening && !S.ptt) {
    stabilizer.reset();
    recognizer.stop();
    p.paused = true;
  }
}

function padKey(k: string) {
  const p = S.pad;
  if (!p) return;
  pausePadListening();
  let t = p.text;
  if (p.fresh && /^[\d.]$/.test(k)) t = ''; // typing replaces the old score; ⌫ and .25 change it
  p.fresh = false;
  if (k === 'back') t = t.slice(0, -1);
  else if (k === 'clear') t = '';
  else if (k === '.') {
    if (!t.includes('.')) t = (t || '0') + '.';
  } else if (/^\.\d+$/.test(k)) {
    t = (t.split('.')[0] || '0') + k; // «.25 / .5 / .75» buttons set the decimals
  } else if (/^\d$/.test(k)) {
    const [int, dec] = t.split('.');
    if (dec !== undefined ? dec.length < 2 : int.length < 2) t = t === '0' ? k : t + k;
  }
  p.text = t;
  renderPad();
}

async function padSubmit() {
  const p = S.pad;
  if (!p) return;
  if (p.stats) return void commitStatsCell(true);
  if (!p.text) return toast('اكتب النقطة', true);
  const value = Number(p.text);
  const check = checkScore(value);
  if (!check.ok) {
    toast(check.error, true);
    return renderPad(check.error);
  }
  // write where the pad was opened, even if the tab/exam changed meanwhile
  if (S.activeId !== p.classId || S.examCol !== p.examCol) {
    S.activeId = p.classId;
    S.examCol = p.examCol;
    render();
  }
  if (await commit(p.student, value)) {
    logHeard(`${p.student.name} → ${fmt(value)}`, 'ok', usePad() ? '🔢' : '⌨');
    closePad();
  } else {
    renderPad(); // overwrite refused: keep typing
    if (!usePad()) renderTable();
  }
}

function renderPad(error = '') {
  const p = S.pad;
  document.body.classList.toggle('pad-open', !!p && usePad());
  if (!p || !usePad()) {
    el.pad.hidden = true;
    el.pad.innerHTML = '';
    return;
  }
  const c = S.classes.find((x) => x.id === p.classId);
  const old = c ? current(c, p.student, p.examCol) : null;
  const value = p.text ? Number(p.text) : null;
  const check = value === null || p.text.endsWith('.') ? null : checkScore(value);
  const msg = error || (check && !check.ok ? check.error : '');
  const key = (k: string, label = k, cls = '') => `<button type="button" class="key ${cls}" data-key="${k}">${label}</button>`;
  el.pad.hidden = false;
  const ok = p.stats ? !p.text || value === old || !!check?.ok : !!p.text && !!check?.ok; // dashboard: empty = clear the score
  // docked like the phone's keyboard: digits left→right, quarters and ✓ on the side
  el.pad.innerHTML = `
    <div class="pad-head">
      <div class="pad-name"><b>${esc(p.student.name)}</b>${old !== null ? ` <span class="muted mono">(${fmt(old)})</span>` : ''}</div>
      <div class="pad-display mono ${msg && !ok ? 'bad' : ''}">${p.text ? esc(p.text) : '<span class="muted">—</span>'}<span class="pad-max muted">/20</span></div>
      <button type="button" class="btn ghost icon" data-key="close" title="إغلاق (Esc)">✕</button>
    </div>
    <div class="pad-msg ${msg && !ok ? 'err' : 'muted'}">${msg && !ok ? esc(msg) : p.stats ? `${esc(shortExamLabel(c?.parsed.exams.find((e) => e.col === p.examCol)?.label ?? ''))} — C ثم ✓ لحذف النقطة` : p.paused ? '⏸ الاستماع متوقف أثناء الكتابة — يعود بعد ✓' : 'قل اسماً آخر لتغيير التلميذ، أو اكتب النقطة'}</div>
    <div class="pad-grid" dir="ltr">
      ${key('1')}${key('2')}${key('3')}${key('.25', '.25', 'frac')}${key('back', '⌫', 'alt')}
      ${key('4')}${key('5')}${key('6')}${key('.5', '.5', 'frac')}<button type="button" class="key ok" data-key="ok" ${ok ? '' : 'disabled'} title="تسجيل ${ok ? fmt(value) : ''}">✓</button>
      ${key('7')}${key('8')}${key('9')}${key('.75', '.75', 'frac')}
      ${key('.', '.', 'alt')}${key('0', '0', 'zero')}${key('clear', 'C', 'alt')}
    </div>`;
}

/** «عاود», ↻, or the watchdog: drop the current phrase and listen afresh. */
function restartListening(msg: string) {
  stabilizer.reset();
  if (S.pending) cancelPending('عاود');
  closePad(false);
  closePick();
  closeTeach();
  el.interim.textContent = '';
  logHeard(msg, 'muted');
  if (!recognizer) return toggleMic();
  if (S.ptt) return; // push-to-talk: nothing is running between presses
  recognizer.restart();
}

/** On load: a student whose name contains a command word («رجع», «لا» …) can't be called by that word alone. */
function warnCommandCollisions(c: ClassState): string[] {
  const idx = nameIndex(c);
  const hits: string[] = [];
  for (const w of COMMAND_WORDS) for (const st of idx.hasToken(w)) hits.push(`«${w}» ⟵ ${st.name}`);
  if (hits.length) {
    const msg = `${c.parsed.className}: كلمات أوامر في أسماء التلاميذ — ${hits.join('، ')}. قل الاسم الكامل أو الرقم.`;
    toast(msg, true);
    console.warn(msg);
  }
  return hits;
}

function runCommand(cmd: Command) {
  const c = active()!;
  const done = (msg: string, cls = 'ok') => {
    logHeard(msg, cls);
    toast(msg, cls === 'err');
  };
  switch (cmd.kind) {
    case 'confirm':
      if (S.pending) return commitPending();
      return done('لا شيء للتأكيد', 'muted');
    case 'cancel':
      if (S.pending) return cancelPending();
      if (S.pick) {
        closePick();
        return done('أُلغي الاختيار', 'muted');
      }
      if (S.teach) {
        closeTeach();
        return done('أُلغي', 'muted');
      }
      return done('لا شيء للإلغاء', 'muted');
    case 'pick':
      if (!S.pick || cmd.index >= S.pick.options.length) return done(`لا يوجد اختيار ${cmd.index + 1}`, 'err');
      return choosePick(cmd.index);
    case 'absent':
      return done('الغياب غير مفعّل', 'err');
    case 'undo':
      logHeard('↶ تراجع', 'ok');
      return undo();
    case 'missing': {
      const miss = missingStudents(c);
      S.showMissing = true;
      renderProgress();
      if (!miss.length) return done('الكل مُدخل ✓');
      const names = miss.slice(0, 4).map((s) => s.name).join('، ');
      return done(`بقي ${miss.length}: ${names}${miss.length > 4 ? '…' : ''}`, 'warn');
    }
    case 'exam': {
      const exam = c.parsed.exams[cmd.index];
      if (!exam) return done('هذا الفرض غير موجود', 'err');
      flushPending();
      closePick();
      closePad();
      S.examCol = exam.col;
      S.voiceTarget = null;
      save();
      render();
      return done(`← ${exam.label}`);
    }
    case 'stop':
      recognizer?.stop();
      return done('■ توقف الاستماع', 'muted');
    case 'export':
      logHeard('⬇ تصدير', 'ok');
      return void exportActive();
    case 'restart':
      return restartListening('↻ من جديد');
  }
}

/**
 * While you are still speaking: highlight the student the partial transcript
 * already points to (nothing is written until the final result).
 */
let liveRow: number | null = null;
function liveHighlight(text: string) {
  const c = active();
  if (!c || !text.trim()) return;
  const r = interpretOne(text, nameIndex(c));
  const st = r.kind === 'entry' || r.kind === 'student' ? r.student : null;
  if (!st || st.row === liveRow || isDone(c, st)) return;
  // «name by voice» mode: a sure name opens the score entry right away, before the phrase ends
  if (S.typeScore && (r.kind === 'entry' || r.kind === 'student') && r.matchScore >= SURE_MATCH && !S.pick && !S.pending && !S.teach && !chatterReason(text, 0)) {
    liveRow = st.row;
    return openPad(st);
  }
  el.tbody.querySelector('tr.live')?.classList.remove('live');
  liveRow = st.row;
  el.tbody.querySelector(`tr[data-row="${st.row}"]`)?.classList.add('live');
  scrollToRow(st.row);
}

function logHeard(outcome: string, cls: string, text = el.lastHeard.textContent || '') {
  S.heard.unshift({ text, outcome, cls });
  S.heard.length = Math.min(S.heard.length, 3);
  el.heardLog.innerHTML = S.heard
    .map((h) => `<li class="${h.cls}"><span class="heard">«${esc(h.text)}»</span> ${esc(h.outcome)}</li>`)
    .join('');
}

// ---------- noisy places: commit a stable partial phrase, restart on «… عاود» ----------
/** A partial phrase that is already a sure, complete entry («name/رقم + valid score»). */
function isCompleteEntry(text: string): boolean {
  const c = active();
  if (!c || chatterReason(text, 0)) return false;
  const r = interpretOne(text, nameIndex(c));
  if (S.typeScore) return (r.kind === 'student' || r.kind === 'entry') && r.matchScore >= SURE_MATCH; // a sure name is enough
  return r.kind === 'entry' && r.ex.score.ok && r.matchScore >= SURE_MATCH;
}
const stabilizer = new Stabilizer(isCompleteEntry, 1000);
let restartTailTimer: number | undefined;
setInterval(() => {
  if (!recognizer?.listening || el.findDlg.open) return;
  const text = stabilizer.check(Date.now());
  if (!text) return;
  // Chrome hasn't heard a pause (noise) but the phrase is clearly done: use it now,
  // and drop the rest of this phrase so it isn't entered twice.
  recognizer.restart();
  handleUtterance([text]);
}, 200);

function onInterim(t: string) {
  el.interim.textContent = t;
  liveHighlight(t);
  stabilizer.feed(t, Date.now());
  // stuck on chatter: «… عاود» at the end of the partial text restarts (the final may never come)
  clearTimeout(restartTailTimer);
  if (endsWithRestart(t)) restartTailTimer = window.setTimeout(() => restartListening('↻ من جديد'), 600);
}

let recognizer: Recognizer | null = null;
function ensureRecognizer(): Recognizer | null {
  if (!Recognizer.supported()) {
    toast('التعرف على الصوت غير متوفر — استعمل Chrome أو Edge', true);
    return null;
  }
  if (recognizer) return recognizer;
  recognizer = new Recognizer('ar-MA');
  // while 🔎 is open, what is heard is a name to look for: it must never reach the score entry
  recognizer.onInterim = (t) => (el.findDlg.open ? findHeard([t], false) : onInterim(t));
  recognizer.onFinal = (res: FinalResult) => (el.findDlg.open ? findHeard(res.alternatives, true) : handleUtterance(res.alternatives, res.confidence));
  recognizer.onDebug = voiceDebugLine;
  voiceDebugLine(recognizer.mobile ? 'mode: mobile — engine opens the mic, restart +250ms' : 'mode: desktop — noise-suppressed mic track');
  recognizer.onStuck = () => logHeard('↻ أعدت الاستماع (ضجيج)', 'muted', el.interim.textContent || '');
  recognizer.onState = (state, msg) => {
    renderMic(state === 'listening' || (state === 'error' && recognizer!.listening));
    if (el.findDlg.open) return renderFindMic(msg); // a toast would be behind the dialog
    if (msg) toast(msg, true);
  };
  return recognizer;
}

// 🐞 debug line: raw Web Speech events (start / end / error codes) — to see what a phone reports
const debugLines: string[] = [];
function voiceDebugLine(line: string) {
  const t = new Date().toTimeString().slice(0, 8);
  debugLines.push(`${t} ${line}`);
  if (debugLines.length > 7) debugLines.shift();
  renderVoiceDebug();
}
function renderVoiceDebug() {
  el.debugBtn.classList.toggle('active', S.voiceDebug);
  el.voiceDebug.hidden = !S.voiceDebug;
  el.voiceDebug.textContent = debugLines.length ? debugLines.join('\n') :'(no voice events yet — tap 🎤)';
  el.voiceDebug.scrollTop = el.voiceDebug.scrollHeight;
}

function renderMic(on = !!recognizer?.listening) {
  el.micBtn.classList.toggle('on', on);
  el.micBtn.textContent = S.ptt ? (on ? '● أتكلم…' : '✋ اضغط وتكلم') : on ? '■ إيقاف' : '🎤 استماع';
  el.micBtn.title = S.ptt ? 'اضغط مطولاً وتكلم (أو اضغط على المسافة)' : 'الاستماع المستمر (ar-MA)';
  el.pttBtn.classList.toggle('active', S.ptt);
  el.typeBtn.classList.toggle('active', S.typeScore);
  el.typeBtn.title = S.typeScore
    ? 'مفعّل: قل الاسم فقط، ثم اكتب النقطة بلوحة الأرقام — انقر لقول النقطة بالصوت'
    : 'قل الاسم بالصوت واكتب النقطة بلوحة الأرقام';
  el.pttBtn.title = S.ptt ? 'وضع الضغط للتحدث مفعّل — انقر للعودة إلى الاستماع المستمر' : 'وضع الضغط للتحدث (للأماكن الصاخبة)';
  // what was heard + commands: hidden unless the user opens it (📝)
  el.voice.hidden = !S.showVoice;
  el.voiceBtn.classList.toggle('active', S.showVoice);
  el.voiceBtn.title = S.showVoice ? 'إخفاء ما سُمع والأوامر' : 'إظهار ما سُمع والأوامر';
}

function toggleMic() {
  const r = ensureRecognizer();
  if (!r) return;
  if (S.pad) S.pad.paused = false; // the user decides now
  if (r.listening) r.stop();
  else {
    void r.start();
      renderMic(true);
  }
}

/** Push-to-talk: listen only while the button / Space is held. */
function holdStart() {
  const r = ensureRecognizer();
  if (!r) return;
  stabilizer.reset();
  void r.holdStart();
  renderMic(true);
}
function holdEnd() {
  recognizer?.holdEnd();
  renderMic(false);
}

function setPtt(on: boolean) {
  if (recognizer?.listening) recognizer.stop();
  S.ptt = on;
  writePref('ptt', on ? '1' : '0');
  renderMic(false);
  toast(on ? '✋ اضغط مطولاً على الزر (أو المسافة) وتكلم' : '🎤 الاستماع المستمر');
}

// ---------- save / export ----------
/** True when «save» will overwrite the original file on disk. */
const savesInPlace = (c: ClassState) => !!c.handle && canWriteFiles();

type SaveResult =
  | { kind: 'file'; n: number }
  | { kind: 'download'; n: number }
  | { kind: 'failed'; msg: string }
  | { kind: 'skipped'; msg: string };

/** Save one class: into its original file when possible, else download a copy. Doesn't render or toast. */
async function saveClass(c: ClassState): Promise<SaveResult> {
  const edits = new Map(Object.entries(c.edits));
  let out: Uint8Array;
  try {
    out = await exportMassar(c.bytes, edits);
  } catch (e: any) {
    return { kind: 'failed', msg: 'فشل التصدير: ' + (e.message ?? e) };
  }
  if (!savesInPlace(c)) return downloadCopy(c, out, edits.size);
  const h = c.handle!;
  const access = await ensureWritable(h);
  if (access === 'needs-click') return { kind: 'failed', msg: 'انقر على زر الحفظ مرة أخرى للسماح بتعديل الملف' };
  if (access === 'denied') return downloadCopy(c, out, edits.size); // not allowed to edit the original
  try {
    // changed outside the app since we opened / last saved it? (new Massar export, Excel…)
    const onDisk = await readHandle(h);
    if (!sameBytes(onDisk, c.bytes) && !sameBytes(onDisk, c.lastSaved)) {
      const ok = await ask(
        `الملف <b>${esc(c.fileName)}</b> تغيّر على القرص منذ فتحه هنا (ربما من Massar أو Excel).<br>استبداله بالنقط المُدخلة هنا؟`,
      );
      if (!ok) return { kind: 'skipped', msg: 'لم يُحفظ (تغيّر على القرص) — افتحه من جديد لترى نسخته الحالية' };
    }
    await writeHandle(h, out);
  } catch (e: any) {
    return { kind: 'failed', msg: writeErrorMessage(e) };
  }
  c.lastSaved = out;
  c.dirty = false;
  return { kind: 'file', n: edits.size };
}

/** No handle (phone, Firefox, or opened the old way): download a copy with the same name. */
function downloadCopy(c: ClassState, out: Uint8Array, nEdits: number): SaveResult {
  const blob = new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = c.fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  c.dirty = false;
  return { kind: 'download', n: nEdits };
}

/** 💾 / «سجل»: the class on screen. */
async function exportActive() {
  const c = active();
  if (!c) return;
  const r = await saveClass(c);
  save();
  render();
  if (r.kind === 'file') toast(`💾 حُفظ في الملف الأصلي ${c.fileName} (${r.n} تعديل)`);
  else if (r.kind === 'download') toast(`⬇ نُزّلت نسخة ${c.fileName} (${r.n} تعديل)`);
  else toast(r.msg, r.kind === 'failed');
}

/** 💾 حفظ الكل: every class with unsaved scores, each into its own file (or a downloaded copy). */
async function saveAll() {
  const todo = S.classes.filter((c) => c.dirty);
  if (!todo.length) return toast('لا توجد تعديلات غير محفوظة');
  el.saveAllBtn.disabled = true;
  const done: string[] = [];
  const downloaded: string[] = [];
  const problems: string[] = [];
  try {
    // ask for edit permission on every file first, while the click still counts (one prompt per file)
    for (const c of todo) if (savesInPlace(c)) await ensureWritable(c.handle!).catch(() => undefined);
    for (const c of todo) {
      const name = c.parsed.className || c.fileName;
      const r = await saveClass(c);
      if (r.kind === 'file') done.push(name);
      else if (r.kind === 'download') downloaded.push(name);
      else problems.push(`${name}: ${r.msg}`);
    }
  } finally {
    el.saveAllBtn.disabled = false;
    save();
    render();
  }
  const parts = [
    done.length ? `💾 حُفظ ${done.length}: ${done.join('، ')}` : '',
    downloaded.length ? `⬇ نُزّلت ${downloaded.length}: ${downloaded.join('، ')}` : '',
    problems.length ? `✗ ${problems.join(' · ')}` : '',
  ].filter(Boolean);
  toast(parts.join(' — '), problems.length > 0);
}

// ---------- phone ⇄ computer: session file ----------
/** Send every open class (files + entered scores) as one .json file: share sheet on phones, download elsewhere. */
async function sendSession() {
  if (!S.classes.length) return toast('لا توجد أقسام مفتوحة لإرسالها', true);
  const name = sessionFileName();
  const text = packSession(S.classes);
  const file = new File([text], name, { type: 'application/json' });
  const nav = navigator as any;
  if (nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: 'Massar — النقط' });
      return toast('📤 أُرسل. افتح الملف على الجهاز الآخر بزر «+ ملفات»');
    } catch (e: any) {
      if (e?.name === 'AbortError') return; // closed the share sheet
      // sharing failed: fall back to a download
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast(`📤 نُزّل ${name} — أرسله لنفسك (واتساب، بريد…) وافتحه على الجهاز الآخر بزر «+ ملفات»`);
}

/** Open a session file from the other device: add its classes / merge its scores. */
async function importSession(f: File) {
  let incoming: SessionClass[];
  try {
    incoming = unpackSession(await f.text()).classes;
  } catch (e: any) {
    return toast(`${f.name}: ${e.message ?? e}`, true);
  }
  const plan: { local?: ClassState; inc: SessionClass; parsed: MassarFile; merge?: ReturnType<typeof mergeEdits> }[] = [];
  for (const inc of incoming) {
    let parsed: MassarFile;
    try {
      parsed = await parseMassar(inc.bytes);
    } catch (e: any) {
      toast(`${inc.fileName}: ${e.message ?? e}`, true);
      continue;
    }
    const local = S.classes.find((c) => sameClass(c.parsed, parsed));
    plan.push({ local, inc, parsed, merge: local && mergeEdits(local, { parsed, edits: inc.edits }) });
  }
  if (!plan.length) return;
  const added = plan.filter((p) => !p.local);
  const merged = plan.filter((p) => p.merge && p.merge.added + p.merge.changed > 0);
  const nNew = merged.reduce((n, p) => n + p.merge!.added, 0);
  const nChanged = merged.reduce((n, p) => n + p.merge!.changed, 0);
  if (!added.length && !merged.length) return toast('📥 لا جديد: كل النقط في هذا الملف موجودة هنا');
  const lines = [
    ...added.map((p) => `➕ قسم جديد: <b>${esc(p.parsed.className || p.inc.fileName)}</b> (${Object.keys(p.inc.edits).length} نقطة)`),
    ...merged.map(
      (p) =>
        `✏️ <b>${esc(p.local!.parsed.className || p.local!.fileName)}</b>: ${p.merge!.added} نقطة جديدة` +
        (p.merge!.changed ? ` · <span class="err">${p.merge!.changed} تختلف عن الموجودة هنا وستُستبدل</span>` : ''),
    ),
  ];
  if (!(await ask(`📥 استيراد النقط من <b>${esc(f.name)}</b>؟<br>${lines.join('<br>')}`))) return;
  for (const p of added) {
    let id = p.inc.fileName;
    while (S.classes.some((c) => c.id === id)) id = '+' + id;
    const nc: ClassState = { id, fileName: p.inc.fileName, bytes: p.inc.bytes, parsed: p.parsed, edits: { ...p.inc.edits }, dirty: Object.keys(p.inc.edits).length > 0, aliases: p.inc.aliases };
    S.classes.push(nc);
    S.activeId = id;
    cellsChanged(nc, Object.keys(nc.edits));
    void syncOpened(nc);
  }
  for (const p of merged) {
    const c = p.local!;
    const before = c.edits;
    c.edits = p.merge!.edits;
    c.dirty = true;
    const touched = new Set([...Object.keys(before), ...Object.keys(c.edits)]);
    cellsChanged(c, [...touched].filter((r) => before[r] !== c.edits[r]));
    // learned names: keep ours, add theirs (only rows that still hold the same student)
    for (const [k, row] of Object.entries(p.inc.aliases ?? {})) {
      if (c.aliases?.[k] !== undefined) continue;
      if (c.parsed.students.some((s) => s.row === row)) c.aliases = { ...(c.aliases ?? {}), [k]: row };
    }
    indexes.delete(c.parsed); // rebuild with the new aliases
    S.activeId = c.id;
  }
  S.selRow = null;
  save();
  render();
  const c = active();
  toast(
    `📥 استُورد: ${nNew + nChanged} نقطة` +
      (added.length ? ` · ${added.length} قسم جديد` : '') +
      (c && savesInPlace(c)
        ? ' — اضغط «💾 حفظ في الملف» لكتابتها في Excel'
        : canWriteFiles()
          ? ' — لحفظها في ملف Excel الأصلي: افتحه بزر «+ ملفات» ثم «💾 حفظ»'
          : ''),
  );
}

// ---------- name matching ----------
const indexes = new WeakMap<MassarFile, NameIndex<Student>>();
function nameIndex(c: ClassState): NameIndex<Student> {
  let idx = indexes.get(c.parsed);
  if (!idx) {
    indexes.set(c.parsed, (idx = new NameIndex(c.parsed.students)));
    for (const [text, row] of Object.entries(c.aliases ?? {})) {
      const st = c.parsed.students.find((s) => s.row === row);
      if (st) idx.addAlias(text, st);
    }
  }
  return idx;
}

/** Remember that `heardText` means `st` in this class (saved with the session). */
function learnAlias(c: ClassState, heardText: string, st: Student) {
  const key = NameIndex.aliasKey(heardText);
  if (!key || key === NameIndex.aliasKey(st.name)) return;
  c.aliases = { ...(c.aliases ?? {}), [key]: st.row };
  nameIndex(c).addAlias(heardText, st);
  save();
  void sync?.pushAliases(c);
  logHeard(`تعلّمت: «${heardText}» = ${st.name}`, 'ok', heardText);
}

function matchName(q: string): MatchResult<Student> | null {
  const c = active();
  if (!c) return null;
  const ref = parseStudentRef(q); // «رقم 5» / «#5»
  if (ref) {
    const st = nameIndex(c).at(ref.n);
    if (!st) return { status: 'none', ranked: [], options: [], more: 0 };
    const m = { student: st, score: 1 };
    return { status: 'confident', ranked: [m], options: [m], more: 0 };
  }
  if (!normalizeArabic(q)) return null;
  return nameIndex(c).match(q);
}

// ---------- teach: an unknown spoken name → click the right student once ----------
function openTeach(nameText: string, ex: Extracted | null) {
  S.teach = { nameText, ex };
  renderTeach();
}
function closeTeach() {
  if (!S.teach) return;
  S.teach = null;
  renderTeach();
}
function renderTeach() {
  const t = S.teach;
  el.teach.hidden = !t;
  el.teach.innerHTML = t
    ? `<span>لم أجد «<b>${esc(t.nameText)}</b>»${t.ex?.score.ok ? ` → <b class="mono">${fmt(t.ex.score.value)}</b>` : ''} — انقر على التلميذ المقصود لأتذكّره</span>` +
      `<button type="button" class="btn ghost small" data-act="cancel">إلغاء Esc</button>`
    : '';
}
function finishTeach(st: Student) {
  const t = S.teach!;
  const c = active()!;
  closeTeach();
  learnAlias(c, t.nameText, st);
  applyVoiceEntry(st, t.ex);
}

/**
 * Resolve "name [score]" without guessing. Used by Enter in the search box
 * (and by voice input in step 4).
 *  - confident → select (and commit if a score was given)
 *  - ambiguous → open the numbered picker and wait
 */
function resolveEntry(nameQuery: string, ex: Extracted | null) {
  const r = matchName(nameQuery);
  if (!r || r.status === 'none') {
    toast(`لم أجد «${nameQuery}»`, true);
    return;
  }
  if (r.status === 'ambiguous') {
    openPick(r.options.map((m) => m.student), r.more, ex);
    return;
  }
  const st = r.options[0].student;
  selectStudent(st, !ex);
  if (ex) commitInline(st, ex);
}

function openPick(options: Student[], more: number, ex: Extracted | null, voice = false, nameText?: string) {
  S.pick = { options, more, ex, voice, nameText };
  S.candidates = [];
  renderCandidates();
  renderPick();
  renderTable();
  updatePreview();
  scrollToRow(S.pick.options[0].row);
}

function closePick() {
  if (!S.pick) return;
  S.pick = null;
  renderPick();
  renderTable();
}

function choosePick(i: number) {
  const p = S.pick;
  const st = p?.options[i];
  if (!p || !st) return;
  closePick();
  // (no alias learning here: «بوزيدي» is legitimately ambiguous between twins)
  if (p.voice) return applyVoiceEntry(st, p.ex);
  selectStudent(st, !p.ex);
  if (p.ex) commitInline(st, p.ex);
}

function renderPick() {
  const p = S.pick;
  const c = active();
  if (!p || !c) {
    el.pick.hidden = true;
    el.pick.innerHTML = '';
    return;
  }
  const score = p.ex?.score.ok ? ` → <span class="mono ok">${fmt(p.ex.score.value)}</span>` : '';
  el.pick.hidden = false;
  el.pick.innerHTML =
    `<span class="pick-q">أي تلميذ؟${score}</span>` +
    p.options
      .map((st, i) => {
        const cur = current(c, st, S.examCol);
        return `<button type="button" data-pick="${i}"><span class="num">${i + 1}</span> ${esc(st.name)}${cur !== null ? ` <span class="mono muted">${fmt(cur)}</span>` : ''}</button>`;
      })
      .join('') +
    (p.more ? `<span class="muted">+${p.more} آخرين — أضف جزءاً من الاسم</span>` : '') +
    `<span class="muted small">اضغط 1–${p.options.length} · Esc للإلغاء</span>`;
}

function selectStudent(st: Student, focusScore = true) {
  S.selRow = st.row;
  el.search.value = st.name;
  S.candidates = [];
  renderCandidates();
  renderTable();
  scrollToRow(st.row);
  updatePreview();
  if (focusScore) {
    el.score.focus();
    el.score.select();
  }
}

function updatePreview() {
  const c = active();
  // inline "name score" in the search box → preview against the top candidate
  const inlineSt = S.inline ? S.candidates[S.candIdx] : undefined;
  const st = inlineSt ?? c?.parsed.students.find((s) => s.row === S.selRow);
  if (S.pick) {
    el.preview.innerHTML = '';
    return;
  }
  if (c && S.live?.status === 'ambiguous' && !S.candTouched && !S.selRow) {
    el.preview.innerHTML = `<span class="warn">⚠ أسماء متقاربة — Enter لعرض الاختيارات، أو اختر بالأسهم</span>`;
    return;
  }
  if (!c || !st) {
    el.preview.innerHTML = S.inline && !S.candidates.length ? `<span class="err">لا يوجد تلميذ بهذا الاسم</span>` : '';
    return;
  }
  const old = current(c, st, S.examCol);
  const raw = inlineSt ? '' : el.score.value;
  let html = `<b>${esc(st.name)}</b>`;
  if (inlineSt) {
    const r = S.inline!.score;
    html += r.ok
      ? ` → <span class="ok mono">${fmt(r.value)}</span>${old !== null ? ` <span class="muted">(الحالية ${fmt(old)})</span>` : ''} <span class="muted">· Enter للتسجيل</span>`
      : ` — <span class="err">${esc(r.error)}</span>`;
  } else if (raw.trim()) {
    const r = parseScore(raw);
    html += r.ok
      ? ` → <span class="ok mono">${fmt(r.value)}</span>${old !== null ? ` <span class="muted">(الحالية ${fmt(old)})</span>` : ''}`
      : ` — <span class="err">${esc(r.error)}</span>`;
  } else if (old !== null) html += ` <span class="muted">(الحالية ${fmt(old)})</span>`;
  el.preview.innerHTML = html;
}

// ---------- rendering ----------
/** «الفرض الأول» → «فرض 1», «الأنشطة المندمجة» → «الأنشطة» (phones) */
function shortExamLabel(label: string): string {
  const n = ['الأول', 'الثاني', 'الثالث', 'الرابع'].findIndex((w) => label.includes(w));
  if (/فرض/.test(label) && n >= 0) return 'فرض ' + (n + 1);
  if (/أنشطة|الأنشطة/.test(label)) return 'الأنشطة';
  return label;
}

const phoneQuery = window.matchMedia('(max-width: 640px)');
function applyPhoneTexts() {
  el.search.placeholder = phoneQuery.matches ? 'الاسم أو الرقم… (رقم 5 · منصوري 15)' : 'الاسم أو رقم التلميذ… (مثال: منصوري 15 · #5 15 · رقم 5 15)';
  el.score.placeholder = phoneQuery.matches ? 'النقطة' : '15.5 / خمسطاش ونص';
}
phoneQuery.addEventListener?.('change', applyPhoneTexts);
applyPhoneTexts();
function render() {
  const c = active();
  if (S.stats && !S.classes.length) S.stats = null;
  el.statsBtn.hidden = el.findBtn.hidden = !S.classes.length;
  el.statsBtn.classList.toggle('active', !!S.stats);
  el.stats.hidden = !S.stats;
  el.drop.hidden = !!c || !!S.stats;
  el.workspace.hidden = !c || !!S.stats;
  renderTabs();
  if (S.stats) return renderStats();
  if (!c) return;
  if (!c.parsed.exams.some((e) => e.col === S.examCol)) S.examCol = c.parsed.exams[0].col;
  el.meta.innerHTML = `<b>${esc(c.parsed.className)}</b> · ${esc(c.parsed.subject)} · ${c.parsed.students.length} تلميذ`;
  el.examPicker.innerHTML = c.parsed.exams
    .map((e) => `<button data-col="${e.col}" class="${e.col === S.examCol ? 'active' : ''}" title="${esc(e.label)}"><span class="long">${esc(e.label)}</span><span class="short">${esc(shortExamLabel(e.label))}</span></button>`)
    .join('');
  el.undoBtn.disabled = S.undo.length === 0;
  const unsaved = S.classes.filter((x) => x.dirty).length;
  el.saveAllBtn.hidden = S.classes.length < 2;
  el.saveAllBtn.textContent = `${canWriteFiles() ? '💾' : '⬇'} حفظ الكل${unsaved ? ` (${unsaved})` : ''}`;
  el.saveAllBtn.title = unsaved
    ? `يحفظ ${unsaved} قسم فيه تعديلات، كل واحد في ملفه الأصلي`
    : 'كل الأقسام محفوظة';
  el.exportBtn.textContent = savesInPlace(c) ? '💾 حفظ في الملف' : '⬇ تنزيل نسخة';
  el.exportBtn.title = savesInPlace(c)
    ? `يكتب النقط في الملف الأصلي ${c.fileName} (نفس المجلد ونفس الاسم)`
    : 'هذا المتصفح لا يسمح بتعديل الملف الأصلي: ينزّل نسخة بنفس الاسم';
  renderProgress();
  renderTable();
  renderPick();
  updatePreview();
}

// ---------- «الإحصائيات» dashboard (read-only; computed live from every open / synced class) ----------
/** Absences aren't read from or written to Massar files yet: every entry is "not absent". */
function viewClass(c: ClassState): ViewClass {
  const exams = c.parsed.exams.map((e) => ({ col: e.col, label: e.label, short: shortExamLabel(e.label), isFard: /فرض/.test(e.label) }));
  const students = c.parsed.students.map((st, i) => ({
    row: st.row,
    num: i + 1,
    name: st.name,
    entries: Object.fromEntries(exams.map((e) => [e.col, { value: current(c, st, e.col), absent: false } as Entry])),
  }));
  const summary = classSummary({ students, exams, entry: (s, col) => s.entries[col] });
  return { id: c.id, name: c.parsed.className || c.fileName, subject: c.parsed.subject, exams, students, summary, done: !!c.done };
}

function renderStats() {
  const st = S.stats!;
  const views = S.classes.map(viewClass);
  const cls = st.classId ? views.find((v) => v.id === st.classId) : undefined;
  if (st.classId && !cls) st.classId = null; // class closed meanwhile
  if (cls && !cls.exams.some((e) => e.col === st.col)) st.col = cls.exams[0].col;
  const keepScroll = el.stats.querySelector('.st-table-wrap')?.scrollLeft;
  const p = S.pad?.stats && S.pad.classId === st.classId ? S.pad : null;
  const edit = p && { row: p.student.row, col: p.examCol, text: p.text, input: !usePad() };
  el.stats.innerHTML = cls
    ? detailsHtml(cls, st.col, st.sort, edit, S.undo.length > 0)
    : overviewHtml(views, globalSummary(views.map((v) => v.summary)), S.statsOrder || S.examCol, S.examCol);
  const wrap = el.stats.querySelector('.st-table-wrap');
  if (wrap && keepScroll != null) wrap.scrollLeft = keepScroll;
  if (cls && el.calcDlg.open) renderCalcOut(); // a score came from the other device meanwhile
  const input = el.stats.querySelector<HTMLInputElement>('#statsCell');
  if (input) {
    input.focus({ preventScroll: true });
    if (p?.fresh) input.select();
    else input.setSelectionRange(input.value.length, input.value.length);
  }
}

// ---------- dashboard table: change a score in place ----------
function openStatsCell(col: string, row: number) {
  const c = S.classes.find((x) => x.id === S.stats?.classId);
  const st = c?.parsed.students.find((s) => s.row === row);
  if (!c || !st) return;
  const old = current(c, st, col);
  S.pad = { classId: c.id, examCol: col, student: st, text: old === null ? '' : String(old), paused: false, stats: true, fresh: true };
  renderStats();
  renderPad();
  // keep the row between the sticky exam tabs and the number pad
  const td = el.stats.querySelector<HTMLElement>('td.editing');
  if (!td) return;
  const r = td.getBoundingClientRect();
  const bottom = (el.pad.hidden ? window.innerHeight : el.pad.getBoundingClientRect().top) - 12;
  const top = 120;
  if (r.bottom > bottom) window.scrollBy(0, r.bottom - bottom);
  else if (r.top < top) window.scrollBy(0, r.top - top);
}

/** Save the cell being typed. `strict`: stay on it when the score is not valid (✓ / Enter); otherwise drop it with a message. */
function commitStatsCell(strict = false): boolean {
  const p = S.pad;
  if (!p?.stats) return true;
  const c = S.classes.find((x) => x.id === p.classId);
  if (!c) {
    closePad(false);
    return true;
  }
  const old = current(c, p.student, p.examCol);
  const value = p.text === '' ? null : Number(p.text);
  if (value !== old) {
    const check = value === null ? null : checkScore(value);
    if (check && !check.ok) {
      toast(check.error, true);
      if (strict) return false;
      closePad(false);
      return true;
    }
    const ref = p.examCol + p.student.row;
    S.undo.push({ classId: c.id, ref, prev: ref in c.edits ? c.edits[ref] : undefined });
    S.pad = null;
    renderPad();
    writeCells(c, [{ ref, value }]);
    toast(`✓ ${p.student.name} → ${fmt(value) || 'فارغ'}`);
  } else closePad(false);
  return true;
}

// ---------- «🧮 حساب»: fill an exam column from others ----------
let calc: (CalcSpec & { classId: string; pointsText: string }) | null = null;
const calcView = () => {
  const c = S.classes.find((x) => x.id === calc?.classId);
  return c && viewClass(c);
};

function openCalc() {
  const c = S.classes.find((x) => x.id === S.stats?.classId);
  if (!c) return;
  const v = viewClass(c);
  const fards = v.exams.filter((e) => e.isFard).map((e) => e.col);
  calc = { classId: c.id, fn: 'avg', src: fards.slice(0, 2), dst: fards[2] ?? '', points: 0, pointsText: '', overwrite: false };
  el.calcTitle.textContent = `🧮 حساب — ${v.name}`;
  renderCalc();
  el.calcDlg.showModal();
}
function renderCalc() {
  const v = calcView();
  if (!v || !calc) return;
  el.calcForm.innerHTML = calcFormHtml(v, calc, calc.pointsText);
  renderCalcOut();
}
function renderCalcOut() {
  const v = calcView();
  if (!v || !calc) return;
  const keep = el.calcOut.querySelector('.calc-list')?.scrollTop ?? 0;
  const { html, writes } = calcPreviewHtml(v, calc);
  el.calcOut.innerHTML = html;
  el.calcOut.querySelector('.calc-list')?.scrollTo(0, keep);
  el.calcApply.disabled = !writes;
  el.calcApply.textContent = writes ? `✓ كتابة ${writes} نقطة` : 'لا شيء للكتابة';
}
function applyCalc() {
  const c = S.classes.find((x) => x.id === calc?.classId);
  if (!c || !calc || !calcReady(calc)) return;
  const dst = calc.dst;
  const rows = calcColumn(c.parsed.students.map((st) => ({ row: st.row, score: (col) => current(c, st, col) })), calc);
  const cells = rows.filter((r) => r.status === 'write' || r.status === 'replace').map((r) => ({ ref: dst + r.row, value: r.value }));
  if (!cells.length) return;
  const batch = Date.now().toString(36);
  for (const { ref } of cells) S.undo.push({ classId: c.id, ref, prev: ref in c.edits ? c.edits[ref] : undefined, batch });
  el.calcDlg.close();
  writeCells(c, cells);
  toast(`✓ كُتبت ${cells.length} نقطة — «↶ تراجع» يلغيها كلها`);
}

el.calcClose.addEventListener('click', () => el.calcDlg.close());
el.calcApply.addEventListener('click', applyCalc);
el.calcDlg.addEventListener('click', (e) => {
  if (e.target === el.calcDlg) return el.calcDlg.close(); // backdrop
  const d = (e.target as HTMLElement).closest<HTMLElement>('[data-calc-fn],[data-calc-src],[data-calc-dst]')?.dataset;
  if (!d || !calc) return;
  if (d.calcFn) {
    calc.fn = d.calcFn as CalcSpec['fn'];
    if (calc.fn === 'add') calc.src = calc.src.slice(0, 1);
  } else if (d.calcSrc) {
    const col = d.calcSrc;
    if (calc.fn === 'add') calc.src = [col];
    else calc.src = calc.src.includes(col) ? calc.src.filter((x) => x !== col) : calcView()!.exams.map((x) => x.col).filter((x) => x === col || calc!.src.includes(x));
  } else if (d.calcDst) calc.dst = d.calcDst;
  renderCalc();
});
el.calcForm.addEventListener('input', (e) => {
  const t = e.target as HTMLInputElement;
  if (!calc) return;
  if (t.id === 'calcOverwrite') calc.overwrite = t.checked;
  else if (t.id === 'calcPoints') {
    const v = cellText(t.value);
    if (v !== t.value) t.value = v;
    calc.pointsText = v;
    calc.points = Number(v) || 0;
  }
  renderCalcOut();
});

// The phone's back button goes back inside the dashboard: overview = 1 history entry, class details = 2.
// Entries are tagged with this page load's id: after a reload on the dashboard, its old entries mean nothing.
let statsDepth = 0;
let afterStatsClose: (() => void) | null = null;
const navId = Math.random().toString(36).slice(2);
if ((history.state as { stats?: number } | null)?.stats) history.replaceState(null, '');
function openStats(classId: string | null = null) {
  closePad(false);
  if (recognizer?.listening) recognizer.stop(); // scores are only typed here, never spoken
  if (!S.stats) {
    S.stats = { classId: null, col: S.examCol, sort: { key: 'num', dir: 1 } };
    history.pushState({ stats: 1, navId }, '');
    statsDepth = 1;
  }
  if (classId && S.stats.classId !== classId) {
    S.stats.classId = classId;
    S.stats.col = S.classes.find((c) => c.id === classId)?.parsed.exams.some((e) => e.col === S.examCol) ? S.examCol : S.stats.col;
    if (statsDepth === 1) {
      history.pushState({ stats: 2, navId }, '');
      statsDepth = 2;
    }
  }
  render();
  window.scrollTo(0, 0);
}
/** Leave the dashboard (rewinding its history entries), then run `then`. */
function leaveStats(then?: () => void) {
  if (!S.stats) return then?.();
  commitStatsCell();
  afterStatsClose = then ?? null;
  if (statsDepth > 0) history.go(-statsDepth);
  else finishLeaveStats();
}
function finishLeaveStats() {
  S.stats = null;
  statsDepth = 0;
  render();
  const f = afterStatsClose;
  afterStatsClose = null;
  if (f) f();
  else window.scrollTo(0, 0);
}
window.addEventListener('popstate', (e) => {
  if (!S.stats) return;
  if (el.calcDlg.open) el.calcDlg.close();
  commitStatsCell();
  const s = e.state as { stats?: number; navId?: string } | null;
  const level = s?.navId === navId ? s.stats ?? 0 : 0;
  if (level >= 2) return; // forward again into a class: keep what is shown
  if (level === 1) {
    statsDepth = 1;
    S.stats.classId = null; // back from a class → overview
    render();
    window.scrollTo(0, 0);
  } else finishLeaveStats();
});

/** Open a student's class on the given exam (from the dashboard or 🔎), then run `then`. */
function jumpTo(classId: string, col: string, row: number, then: (st: Student) => void) {
  leaveStats(() => {
    const c = S.classes.find((x) => x.id === classId);
    const st = c?.parsed.students.find((s) => s.row === row);
    if (!c || !st) return;
    closePad(false);
    S.activeId = c.id;
    S.examCol = col;
    S.selRow = null;
    S.pick = null;
    S.voiceTarget = null;
    el.search.value = el.score.value = '';
    save();
    render();
    then(st);
  });
}

/** Missing student tapped: go to entry for this student and exam. */
function enterFromStats(classId: string, col: string, row: number) {
  jumpTo(classId, col, row, (st) => (S.typeScore ? openPad(st) : selectStudent(st)));
}

// ---------- 🔎 find a student in any class, by typing or by voice ----------
const FIND_MAX = 30;
let findHits: Hit<Student>[] = [];
let findIdx = 0;
let findOpen = false;
let findResume = false; // the class was listening when 🔎 opened → listen again if it is closed without a choice

function openFind() {
  if (!S.classes.length || el.findDlg.open) return;
  findResume = !S.ptt && !!(recognizer?.listening || S.pad?.paused);
  flushPending();
  commitStatsCell();
  closePad(false);
  closePick();
  closeTeach();
  recognizer?.cancel();
  clearTimeout(restartTailTimer);
  stabilizer.reset();
  el.interim.textContent = '';
  el.findInput.value = '';
  el.findMic.hidden = !Recognizer.supported();
  el.findDlg.showModal();
  findOpen = true;
  el.findInput.focus();
  renderFind([]);
  renderFindMic();
}

/** Done here and not on the dialog's `close` event, which can come late. */
function closeFind() {
  if (!findOpen) return;
  findOpen = false;
  recognizer?.cancel(); // first: a name still being heard must not reach the class
  if (el.findDlg.open) el.findDlg.close();
  renderMic(false);
  if (findResume && recognizer) {
    void recognizer.start();
    renderMic(true);
  }
  findResume = false;
}

function renderFindMic(message = '') {
  const on = !!recognizer?.listening;
  el.findMic.classList.toggle('on', on);
  el.findMic.textContent = on ? '■' : '🎤';
  el.findMic.title = on ? 'إيقاف الاستماع' : 'قل اسم التلميذ';
  el.findMic.setAttribute('aria-label', el.findMic.title);
  if (message) el.findHint.textContent = message;
  else if (!el.findInput.value.trim()) el.findHint.textContent = on ? 'أسمعك… قل اسم التلميذ' : `في كل الأقسام المفتوحة (${S.classes.length})`;
}

function renderFind(queries: string[]) {
  const asked = queries.some((q) => normalizeArabic(q));
  const all = asked ? searchAll(S.classes.map((c) => ({ id: c.id, index: nameIndex(c) })), queries) : [];
  findHits = all.slice(0, FIND_MAX);
  findIdx = 0;
  if (asked)
    el.findHint.textContent = !all.length
      ? 'لا يوجد تلميذ بهذا الاسم في الأقسام المفتوحة'
      : all.length > FIND_MAX
        ? `أول ${FIND_MAX} من ${all.length} — أضف جزءاً من الاسم`
        : `عدد النتائج: ${all.length}`;
  el.findList.innerHTML = findHits
    .map((h, i) => {
      const c = S.classes.find((x) => x.id === h.classId)!;
      const exam = c.parsed.exams[0];
      const v = current(c, h.student, exam.col);
      return `<li><button type="button" data-hit="${i}" class="${i === findIdx ? 'sel' : ''}">
        <span class="find-name">${esc(h.student.name)}</span>
        <span class="find-class">${esc(c.parsed.className || c.fileName)}</span>
        <span class="find-score">${esc(shortExamLabel(exam.label))}: ${v === null ? '—' : `<b class="mono" dir="ltr">${fmt(v)}</b>`}</span>
      </button></li>`;
    })
    .join('');
  el.findList.scrollTop = 0;
}

function findHeard(readings: string[], final: boolean) {
  const said = readings.filter((r) => r.trim());
  if (!said.length || !recognizer?.listening) return; // silence, or a late result after stopping
  el.findInput.value = said[0];
  renderFind(said);
  if (final) {
    recognizer.cancel(); // one name per press
    renderFindMic();
  }
}

/** A result was chosen: its class opens on the first exam with the student's score highlighted. */
function chooseHit(i: number) {
  const h = findHits[i];
  const c = S.classes.find((x) => x.id === h?.classId);
  if (!h || !c) return;
  const col = c.parsed.exams[0].col;
  findResume = false;
  closeFind();
  jumpTo(c.id, col, h.student.row, (st) => {
    S.found = { classId: c.id, col, row: st.row };
    selectStudent(st, false);
  });
}

el.findBtn.addEventListener('click', openFind);
el.findClose.addEventListener('click', closeFind);
el.findDlg.addEventListener('cancel', (e) => {
  e.preventDefault(); // Esc / phone back button
  closeFind();
});
el.findDlg.addEventListener('click', (e) => {
  if (e.target === el.findDlg) return closeFind(); // backdrop
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-hit]');
  if (b) chooseHit(+b.dataset.hit!);
});
el.findDlg.addEventListener('close', () => !el.findDlg.open && closeFind()); // closed by the browser itself
el.findInput.addEventListener('input', () => {
  if (recognizer?.listening) recognizer.cancel(); // typing takes over
  renderFind([el.findInput.value]);
  renderFindMic();
});
el.findInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    chooseHit(findIdx);
  } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && findHits.length) {
    e.preventDefault();
    findIdx = (findIdx + (e.key === 'ArrowDown' ? 1 : -1) + findHits.length) % findHits.length;
    el.findList.querySelectorAll<HTMLElement>('[data-hit]').forEach((b, i) => {
      b.classList.toggle('sel', i === findIdx);
      if (i === findIdx) b.scrollIntoView({ block: 'nearest' });
    });
  }
});
el.findMic.addEventListener('click', () => {
  const r = ensureRecognizer();
  if (!r) return;
  if (r.listening) r.cancel();
  else {
    el.findInput.value = '';
    renderFind([]);
    el.findInput.blur(); // no phone keyboard over the results
    void r.start();
  }
  renderFindMic();
});

el.statsBtn.addEventListener('click', () => (S.stats ? leaveStats() : openStats()));
el.stats.addEventListener('click', (e) => {
  if ((e.target as HTMLElement).id === 'statsCell') return; // moving the caret
  const t = (e.target as HTMLElement).closest<HTMLElement>(
    '[data-stats-class],[data-stats-back],[data-stats-exam],[data-stats-missing],[data-stats-sort],[data-stats-order],[data-stats-cell],[data-stats-calc],[data-stats-undo],[data-stats-done]',
  );
  if (!S.stats) return;
  commitStatsCell(); // anywhere else: the score being typed is saved first
  if (!t) return;
  const d = t.dataset;
  if (d.statsCell) {
    const [col, row] = d.statsCell.split(':');
    return openStatsCell(col, +row);
  }
  if (d.statsDone) {
    const c = S.classes.find((x) => x.id === d.statsDone);
    if (!c) return;
    c.done = !c.done;
    cellsChanged(c, [DONE]);
    save();
    renderStats();
    return [...el.stats.querySelectorAll<HTMLElement>('[data-stats-done]')].find((b) => b.dataset.statsDone === c.id)?.focus({ preventScroll: true });
  }
  if (d.statsCalc !== undefined) return openCalc();
  if (d.statsUndo !== undefined) return undo();
  if (d.statsOrder) {
    S.statsOrder = d.statsOrder;
    writePref('statsOrder', S.statsOrder);
    return renderStats();
  }
  if (d.statsClass) return openStats(d.statsClass);
  if (d.statsBack !== undefined) return history.back();
  if (d.statsExam) {
    S.stats.col = d.statsExam;
    return renderStats();
  }
  if (d.statsMissing && S.stats.classId) return enterFromStats(S.stats.classId, S.stats.col, +d.statsMissing);
  if (d.statsSort) {
    const s = S.stats.sort;
    // numbers: highest first on the first tap; # and name: A→Z first
    S.stats.sort = s.key === d.statsSort ? { key: s.key, dir: (s.dir === 1 ? -1 : 1) as 1 | -1 } : { key: d.statsSort, dir: d.statsSort === 'num' || d.statsSort === 'name' ? 1 : -1 };
    renderStats();
  }
});

// computer: typing in a cell of the dashboard table (Enter = save and go to the next student)
el.stats.addEventListener('input', (e) => {
  const input = e.target as HTMLInputElement;
  if (input.id !== 'statsCell' || !S.pad?.stats) return;
  const t = cellText(input.value);
  if (t !== input.value) input.value = t;
  S.pad.text = t;
  S.pad.fresh = false;
});
el.stats.addEventListener('keydown', (e) => {
  const p = S.pad;
  if ((e.target as HTMLElement).id !== 'statsCell' || !p?.stats) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    return closePad(false);
  }
  if (e.key !== 'Enter' && e.key !== 'Tab') return;
  e.preventDefault();
  // Enter: next student; Tab: next exam (Shift = back), in the order shown before saving
  const cells = [...el.stats.querySelectorAll<HTMLElement>('[data-stats-cell]')].map((x) => x.dataset.statsCell!);
  const here = `${p.examCol}:${p.student.row}`;
  const lane = e.key === 'Enter' ? cells.filter((x) => x.startsWith(p.examCol + ':')) : cells;
  const next = lane[lane.indexOf(here) + (e.shiftKey ? -1 : 1)];
  if (!commitStatsCell(true) || !next) return;
  const [col, row] = next.split(':');
  openStatsCell(col, +row);
});

function renderTabs() {
  el.tabs.innerHTML = S.classes
    .map(
      (c) =>
        `<div class="tab ${c.id === S.activeId ? 'active' : ''}" data-id="${esc(c.id)}" title="${esc(c.fileName)}">` +
        (c.dirty ? '<span class="dot" title="تعديلات غير مصدّرة"></span>' : '') +
        `${esc(c.parsed.className || c.fileName)}<span class="x" data-close="${esc(c.id)}">×</span></div>`,
    )
    .join('');
}

function missingStudents(c: ClassState) {
  return c.parsed.students.filter((st) => current(c, st, S.examCol) === null);
}

function renderProgress() {
  const c = active()!;
  const total = c.parsed.students.length;
  const miss = missingStudents(c);
  const done = total - miss.length;
  el.progressBar.style.width = `${(100 * done) / total}%`;
  el.progressText.textContent = `${done}/${total}`;
  el.missingToggle.textContent = miss.length ? `بدون نقطة (${miss.length}) ${S.showMissing ? '▴' : '▾'}` : 'الكل مُدخل ✓';
  el.missingToggle.disabled = !miss.length;
  el.missing.hidden = !S.showMissing || !miss.length;
  el.missing.innerHTML = miss.map((st) => `<button data-row="${st.row}">${esc(st.name)}</button>`).join('');
  el.doneToggle.hidden = !done;
  el.doneToggle.classList.toggle('active', S.showAll);
  el.doneToggle.textContent = S.showAll ? `🙈 إخفاء المُدخلين (${done})` : `👁 إظهار الكل (${done} مُدخل)`;
  el.doneToggle.title = S.showAll
    ? 'إخفاء التلاميذ الذين عندهم نقطة — ولا يمكن مناداتهم بالصوت'
    : 'التلاميذ الذين عندهم نقطة مخفيون ولا يمكن مناداتهم بالصوت (لتجنب الخطأ). اضغط لرؤيتهم وتعديلهم';
}

function renderTable() {
  const c = active();
  if (!c) return;
  const exams = c.parsed.exams;
  el.thead.innerHTML =
    '<tr><th class="idx">#</th><th class="name">الاسم</th>' +
    exams.map((e) => `<th class="${e.col === S.examCol ? 'active-col' : 'other-col'}" style="text-align:center">${esc(e.label)}</th>`).join('') +
    '</tr>';
  // computer + «name by voice»: the found student's cell is where the score is typed
  const p = S.pad && !S.pad.stats && !usePad() && S.pad.classId === c.id ? S.pad : null;
  const f = S.found?.classId === c.id && S.found.col === S.examCol && S.found.row === S.selRow ? S.found : null;
  const rows = c.parsed.students.map((st, i) => ({ st, i })).filter(({ st }) => !isDone(c, st) || st.row === p?.student.row || st.row === f?.row);
  el.tbody.innerHTML = rows.length
    ? rows
    .map(({ st, i }) => {
      const tds = exams
        .map((e) => {
          const ref = e.col + st.row;
          const cls = ['score', 'mono', e.col === S.examCol ? 'active-col' : 'other-col', ref in c.edits ? 'edited' : '', current(c, st, e.col) === 0 ? 'zero' : ''].join(' ');
          if (p && p.student.row === st.row && p.examCol === e.col) {
            const old = current(c, st, e.col);
            return `<td class="${cls} editing"><input id="cellInput" inputmode="decimal" autocomplete="off" dir="ltr" value="${esc(p.text)}" placeholder="${old !== null ? fmt(old) : '—'}" /></td>`;
          }
          return `<td class="${cls}">${fmt(current(c, st, e.col))}</td>`;
        })
        .join('');
      const pickNo = S.pick ? S.pick.options.indexOf(st) + 1 : 0;
      const rowCls = st.row === S.selRow ? 'hl' : pickNo ? 'opt' : '';
      return `<tr data-row="${st.row}" class="${rowCls}" ${pickNo ? `data-pickno="${pickNo}"` : ''}><td class="idx">${pickNo ? `<span class="pickno">${pickNo}</span>` : i + 1}</td><td class="name">${esc(st.name)}</td>${tds}</tr>`;
    })
    .join('')
    : `<tr class="all-done"><td colspan="${2 + exams.length}">✓ كل التلاميذ عندهم نقطة في هذا الفرض — «إظهار الكل» لرؤيتهم أو تعديلهم</td></tr>`;
  const input = el.tbody.querySelector<HTMLInputElement>('#cellInput');
  if (input) {
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
  }
}

/** Digits typed in the cell (Arabic digits and «,» accepted). */
function cellText(raw: string): string {
  return raw
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[,٫]/g, '.')
    .replace(/[^0-9.]/g, '')
    .replace(/(\..*)\./g, '$1');
}

function renderCandidates() {
  if (!S.candidates.length) {
    el.candidates.hidden = true;
    return;
  }
  const c = active()!;
  el.candidates.hidden = false;
  el.candidates.innerHTML = S.candidates
    .map(
      (st, i) =>
        `<li data-row="${st.row}" class="${i === S.candIdx ? 'sel' : ''}"><span><span class="num">${i + 1}.</span> ${esc(st.name)}</span><span class="mono muted">${fmt(current(c, st, S.examCol))}</span></li>`,
    )
    .join('');
}

function scrollToRow(row: number) {
  // center the row in the visible area BELOW the sticky controls (scrollIntoView would hide it under them)
  requestAnimationFrame(() => {
    const tr = el.tbody.querySelector<HTMLElement>(`tr[data-row="${row}"]`);
    const controls = document.querySelector<HTMLElement>('.controls');
    if (!tr || !controls) return;
    const ctrlBottom = Math.max(0, controls.getBoundingClientRect().bottom); // phones: controls scroll away
    const r = tr.getBoundingClientRect();
    const bottom = el.pad.hidden ? window.innerHeight : el.pad.getBoundingClientRect().top; // keep the row above the number pad
    const visibleMid = ctrlBottom + (bottom - ctrlBottom) / 2;
    window.scrollTo({ top: window.scrollY + r.top + r.height / 2 - visibleMid, behavior: 'auto' }); // instant: smooth scrolling felt slow
  });
}

/** "name + score" typed in the search box, Enter pressed */
async function commitInline(st: Student, ex: Extracted) {
  S.inline = null;
  if (!ex.score.ok) {
    toast(ex.score.error, true);
    el.score.value = ex.scoreText;
    el.score.focus();
    updatePreview();
    return;
  }
  if (await commit(st, ex.score.value)) {
    el.search.value = el.score.value = '';
    updatePreview();
  }
  el.search.focus();
}

// ---------- small UI helpers ----------
let toastTimer: number | undefined;
function toast(msg: string, err = false) {
  el.toast.textContent = msg;
  el.toast.className = 'toast' + (err ? ' err' : '');
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.toast.hidden = true), err ? 5000 : 2200);
}

let pendingAsk: ((ok: boolean) => void) | null = null;
function ask(html: string): Promise<boolean> {
  pendingAsk?.(false); // never leave an older question dangling
  return new Promise((resolve) => {
    pendingAsk = resolve;
    el.confirmText.innerHTML = html;
    el.confirm.showModal();
  });
}
function answerAsk(ok: boolean) {
  const r = pendingAsk;
  pendingAsk = null;
  if (el.confirm.open) el.confirm.close();
  r?.(ok);
}
// Resolve synchronously from the clicked button (the dialog 'close' event can be delayed)
el.confirm.querySelector('form')!.addEventListener('submit', (e) => {
  e.preventDefault();
  answerAsk((e.submitter as HTMLButtonElement | null)?.value === 'ok');
});
el.confirm.addEventListener('cancel', (e) => {
  e.preventDefault();
  answerAsk(false); // Escape
});

// ---------- events ----------
// Chrome/Edge on a computer: open with the system picker so «save» can overwrite the original file
el.openBtn.addEventListener('click', (e) => {
  if (!canWriteFiles()) return; // default: the hidden <input type=file>
  e.preventDefault();
  pickFiles()
    .then((opened) => opened && addFiles(opened))
    .catch((err) => toast('تعذّر فتح الملفات: ' + (err?.message ?? err), true));
});
el.fileInput.addEventListener('change', () => {
  if (el.fileInput.files) addFiles(el.fileInput.files);
  el.fileInput.value = '';
});
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  document.body.classList.add('dragging');
});
window.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) document.body.classList.remove('dragging');
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  document.body.classList.remove('dragging');
  if (e.dataTransfer?.files.length) openedFromDrop(e.dataTransfer).then(addFiles);
});

el.tabs.addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  const close = t.closest<HTMLElement>('[data-close]');
  if (close) return void closeClass(close.dataset.close!);
  const tab = t.closest<HTMLElement>('[data-id]');
  if (tab && S.stats) return void leaveStats(() => {
    S.activeId = tab.dataset.id!;
    save();
    render();
  });
  if (tab) {
    closePad();
    S.activeId = tab.dataset.id!;
    S.selRow = null;
    S.pick = null;
    S.voiceTarget = null;
    el.search.value = el.score.value = '';
    save();
    render();
  }
});

el.examPicker.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-col]');
  if (!b) return;
  closePad();
  S.examCol = b.dataset.col!;
  save();
  render();
});

el.doneToggle.addEventListener('click', () => {
  S.showAll = !S.showAll;
  render();
  toast(S.showAll ? '👁 كل التلاميذ ظاهرون — ويمكن مناداتهم بالصوت' : '🙈 المُدخلون مخفيون');
});
el.missingToggle.addEventListener('click', () => {
  S.showMissing = !S.showMissing;
  renderProgress();
});
el.missing.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-row]');
  const st = active()?.parsed.students.find((s) => s.row === +b?.dataset.row!);
  if (st && S.typeScore) return openPad(st);
  if (st) {
    S.voiceTarget = st;
    selectStudent(st);
  }
});

// computer: typing the score in the student's cell
el.tbody.addEventListener('input', (e) => {
  const input = e.target as HTMLInputElement;
  if (input.id !== 'cellInput' || !S.pad) return;
  const t = cellText(input.value);
  if (t !== input.value) input.value = t;
  S.pad.text = t;
  pausePadListening(); // first key: stop listening until it's saved
});
el.tbody.addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).id !== 'cellInput' || !S.pad) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    void padSubmit();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closePad();
  }
});

el.tbody.addEventListener('click', (e) => {
  if ((e.target as HTMLElement).id === 'cellInput') return; // clicking inside the cell being typed
  const tr = (e.target as HTMLElement).closest<HTMLElement>('tr[data-row]');
  const st = active()?.parsed.students.find((s) => s.row === +tr?.dataset.row!);
  if (!st) return;
  if (S.teach) return finishTeach(st); // "this is who I meant"
  if (S.typeScore) return openPad(st);
  S.voiceTarget = st;
  selectStudent(st);
});
el.teach.addEventListener('click', (e) => {
  if ((e.target as HTMLElement).closest('[data-act="cancel"]')) closeTeach();
});

el.search.addEventListener('input', () => {
  S.selRow = null;
  closePick();
  // «رقم 5 15» / «#5 15»: the number picks the student, the rest is the score
  const ref = parseStudentRef(el.search.value);
  const ex = ref ? ref.ex : extractTrailingScore(el.search.value);
  S.inline = ref ? (ref.ex ? { ...ref.ex, name: ref.refText } : null) : ex && ex.name ? ex : null;
  S.live = matchName(S.inline ? S.inline.name : el.search.value);
  S.candidates = (S.live?.ranked ?? []).slice(0, 8).map((m) => m.student);
  S.candIdx = 0;
  S.candTouched = false;
  renderCandidates();
  renderTable();
  if (S.candidates[0]) scrollToRow(S.candidates[0].row);
  updatePreview();
});
el.search.addEventListener('keydown', (e) => {
  if (S.pick) return; // picker keys are handled globally
  if (!S.candidates.length) {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (S.selRow) el.score.focus();
      else if (el.search.value.trim()) resolveEntry(S.inline ? S.inline.name : el.search.value, S.inline);
    }
    return;
  }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    S.candIdx = (S.candIdx + (e.key === 'ArrowDown' ? 1 : -1) + S.candidates.length) % S.candidates.length;
    S.candTouched = true;
    renderCandidates();
    updatePreview();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const inline = S.inline;
    if (S.candTouched) {
      // explicit choice from the dropdown
      const st = S.candidates[S.candIdx];
      selectStudent(st, !inline);
      if (inline) commitInline(st, inline);
    } else {
      resolveEntry(inline ? inline.name : el.search.value, inline);
    }
  } else if (e.key === 'Escape') {
    S.candidates = [];
    renderCandidates();
  } else if (/^[1-9]$/.test(e.key) && e.altKey) {
    const st = S.candidates[+e.key - 1];
    if (st) {
      e.preventDefault();
      selectStudent(st);
    }
  }
});
el.candidates.addEventListener('mousedown', (e) => {
  const li = (e.target as HTMLElement).closest<HTMLElement>('li[data-row]');
  const st = S.candidates.find((s) => s.row === +li?.dataset.row!);
  if (st) {
    e.preventDefault();
    selectStudent(st);
  }
});
el.search.addEventListener('blur', () => setTimeout(() => ((S.candidates = []), renderCandidates()), 150));

el.score.addEventListener('input', () => {
  if (S.pad) pausePadListening(); // typing the score: stop listening until it's saved
  updatePreview();
});
el.score.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && S.pad) {
    e.preventDefault();
    closePad();
    el.score.value = '';
    el.score.blur();
    updatePreview();
  }
});
el.entry.addEventListener('submit', async (e) => {
  e.preventDefault();
  const st = active()?.parsed.students.find((s) => s.row === S.selRow);
  if (!st) {
    toast('اختر تلميذاً أولاً', true);
    el.search.focus();
    return;
  }
  const r = parseScore(el.score.value);
  if (!r.ok) {
    toast(r.error, true);
    el.score.select();
    return;
  }
  if (await commit(st, r.value)) {
    el.search.value = el.score.value = '';
    updatePreview();
    if (S.pad) {
      logHeard(`${st.name} → ${fmt(r.value)}`, 'ok', '⌨');
      closePad(); // listen again for the next name
      el.score.blur();
    } else el.search.focus();
  }
});

el.undoBtn.addEventListener('click', undo);
el.micBtn.addEventListener('click', () => {
  if (!S.ptt) toggleMic();
});
// push-to-talk: hold the mic button (mouse, finger or pen)
el.micBtn.addEventListener('pointerdown', (e) => {
  if (!S.ptt) return;
  e.preventDefault();
  try {
    el.micBtn.setPointerCapture(e.pointerId); // keep the hold even if the finger slides off
  } catch {
    /* some devices refuse capture */
  }
  holdStart();
});
for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture'] as const)
  el.micBtn.addEventListener(ev, () => {
    if (S.ptt && recognizer?.listening) holdEnd();
  });
el.micBtn.addEventListener('contextmenu', (e) => S.ptt && e.preventDefault()); // long-press menu on phones
// push-to-talk on a keyboard: hold Space (when not typing)
const typingTarget = (t: EventTarget | null) => t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement;
window.addEventListener('keydown', (e) => {
  if (S.ptt && !S.stats && !el.findDlg.open && e.code === 'Space' && !e.repeat && !typingTarget(e.target) && !el.confirm.open) {
    e.preventDefault();
    holdStart();
  }
});
window.addEventListener('keyup', (e) => {
  if (S.ptt && !el.findDlg.open && e.code === 'Space' && !typingTarget(e.target)) {
    e.preventDefault();
    holdEnd();
  }
});
el.pttBtn.addEventListener('click', () => setPtt(!S.ptt));
el.debugBtn.addEventListener('click', () => {
  S.voiceDebug = !S.voiceDebug;
  writePref('voiceDebug', S.voiceDebug ? '1' : '0');
  renderVoiceDebug();
});
renderVoiceDebug();
el.restartBtn.addEventListener('click', () => restartListening('↻ من جديد'));
el.voiceBtn.addEventListener('click', () => {
  S.showVoice = !S.showVoice;
  writePref('showVoice', S.showVoice ? '1' : '0');
  renderMic();
});
el.pending.addEventListener('click', (e) => {
  const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
  if (act === 'ok') commitPending();
  else if (act === 'cancel') cancelPending();
});
// Pending voice entry: Enter = commit now, Esc = cancel (capture phase, before inputs see the key)
window.addEventListener(
  'keydown',
  (e) => {
    if (!S.pending || el.confirm.open) return;
    if (e.key === 'Enter' || e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Enter') commitPending();
      else cancelPending();
    }
  },
  true,
);
el.exportBtn.addEventListener('click', exportActive);
el.saveAllBtn.addEventListener('click', () => void saveAll());

// number pad
el.pad.addEventListener('click', (e) => {
  const k = (e.target as HTMLElement).closest<HTMLElement>('[data-key]')?.dataset.key;
  if (!k) return;
  if (k === 'close') return closePad();
  if (k === 'ok') return void padSubmit();
  padKey(k);
});
window.addEventListener(
  'keydown',
  (e) => {
    if (el.confirm.open || el.syncDlg.open || el.findDlg.open || typingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
    const digitKey = e.key.length === 1 && /[0-9٠-٩.,]/.test(e.key);
    if (!S.pad) {
      if (S.stats) return;
      // typed a digit while the name is still being heard: open that student's cell with the digit in it
      const c = active();
      const st = liveRow != null ? c?.parsed.students.find((s) => s.row === liveRow) : undefined;
      if (S.typeScore && digitKey && st && !S.pick && !S.teach) {
        e.preventDefault();
        openPad(st, cellText(e.key));
      }
      return;
    }
    if (!usePad()) {
      const input = document.querySelector<HTMLInputElement>(S.pad.stats ? '#statsCell' : '#cellInput');
      if (digitKey && input) input.focus(); // the key lands in the cell
      else if (e.key === 'Escape') closePad();
      return;
    }
    const ar = '٠١٢٣٤٥٦٧٨٩'.indexOf(e.key);
    const k = ar >= 0 ? String(ar) : e.key;
    let handled = true;
    if (/^\d$/.test(k)) padKey(k);
    else if (k === '.' || k === ',' || k === '٫') padKey('.');
    else if (k === 'Backspace') padKey('back');
    else if (k === 'Delete') padKey('clear');
    else if (k === 'Enter') void padSubmit();
    else if (k === 'Escape') closePad();
    else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  },
  true,
);
el.typeBtn.addEventListener('click', () => {
  S.typeScore = !S.typeScore;
  writePref('typeScore', S.typeScore ? '1' : '0');
  closePad();
  renderMic();
  toast(S.typeScore ? '🔢 قل الاسم، ثم اكتب النقطة بلوحة الأرقام' : '🗣 قل الاسم والنقطة بالصوت');
});

el.pick.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-pick]');
  if (b) choosePick(+b.dataset.pick!);
});

window.addEventListener('keydown', (e) => {
  if (S.teach && e.key === 'Escape') {
    e.preventDefault();
    return closeTeach();
  }
  if (S.pick && !el.confirm.open) {
    const n = '١٢٣٤٥٦٧٨٩'.indexOf(e.key) + 1 || +e.key;
    if (n >= 1 && n <= S.pick.options.length && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      return choosePick(n - 1);
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      closePick();
      el.search.focus();
      return;
    }
  }
  const t = e.target as HTMLElement;
  const typing = (t instanceof HTMLInputElement && t.value !== '') || el.confirm.open;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) {
    e.preventDefault();
    undo();
  }
});
window.addEventListener('beforeunload', (e) => {
  // data is autosaved (and synced), but remind about saving into Excel on the computer
  if (S.classes.some((c) => c.dirty) && (canWriteFiles() || !sync)) e.preventDefault();
});

// ---------- real-time sync between the user's devices (end-to-end encrypted) ----------
interface SyncSaved extends LinkInfo {
  ignored?: string[]; // class keys closed on this device
  merged?: string[]; // class keys already compared in full with this link
}
let sync: SyncEngine | null = null;
let syncSaved: SyncSaved | null = null;
let syncDetail = '';

/** Firebase settings: the real project, or (dev only, ?emu) the local emulator. */
function syncSetup(): { config: Record<string, string>; emulator?: { host: string; dbPort: number; authPort: number } } | null {
  if (import.meta.env.DEV && new URLSearchParams(location.search).has('emu')) {
    return {
      config: { apiKey: 'demo-key', projectId: 'demo-massar', databaseURL: 'http://127.0.0.1:9000?ns=demo-massar' },
      emulator: { host: '127.0.0.1', dbPort: 9000, authPort: 9099 },
    };
  }
  return firebaseConfig ? { config: firebaseConfig } : null;
}

function saveSyncLink() {
  idbSet('sync', syncSaved ?? null).catch(() => undefined);
}
function ignoreClass(key: string) {
  if (!syncSaved) return;
  syncSaved.ignored = [...new Set([...(syncSaved.ignored ?? []), key])];
  saveSyncLink();
}
function unignoreClass(key: string) {
  if (!syncSaved?.ignored?.includes(key)) return;
  syncSaved.ignored = syncSaved.ignored.filter((k) => k !== key);
  saveSyncLink();
}

function setClassMerged(key: string, on: boolean) {
  if (!syncSaved || !!syncSaved.merged?.includes(key) === on) return;
  syncSaved.merged = on ? [...(syncSaved.merged ?? []), key] : syncSaved.merged!.filter((k) => k !== key);
  saveSyncLink();
}

// «which score to keep?»: one class at a time
let conflict: { c: ClassState; list: Conflict[]; picks: Choice[]; done: (p: Pick[] | null) => void } | null = null;
let conflictQueue: Promise<unknown> = Promise.resolve();
function askConflicts(c: ClassState, list: Conflict[]): Promise<Pick[] | null> {
  const engine = sync;
  const next = conflictQueue.then(() => {
    if (sync !== engine || !S.classes.includes(c)) return null; // unlinked or closed while waiting
    return new Promise<Pick[] | null>((done) => {
      conflict = { c, list, picks: defaultPicks(list), done };
      renderConflicts();
      el.conflictDlg.showModal();
      el.conflictBody.scrollTop = 0;
    });
  });
  conflictQueue = next;
  return next;
}
function renderConflicts() {
  if (!conflict) return;
  const top = el.conflictBody.querySelector('.cf-list')?.scrollTop ?? 0;
  el.conflictBody.innerHTML = conflictsHtml(conflict.c.parsed, conflict.list, conflict.picks);
  el.conflictBody.querySelector('.cf-list')!.scrollTop = top;
  const left = conflict.picks.filter((p) => !p).length;
  el.conflictApply.disabled = left > 0;
  el.conflictApply.textContent = left ? `بقي ${left} للاختيار` : `✓ اعتماد (${conflict.list.length})`;
}
function answerConflicts(picks: Pick[] | null) {
  const q = conflict;
  conflict = null;
  if (el.conflictDlg.open) el.conflictDlg.close();
  q?.done(picks);
}
el.conflictBody.addEventListener('click', (e) => {
  if (!conflict) return;
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-cf]');
  if (!b) return;
  const pick = b.dataset.cf as Pick;
  if (b.dataset.i === undefined) conflict.picks = conflict.picks.map(() => pick);
  else conflict.picks[+b.dataset.i] = pick;
  renderConflicts();
});
el.conflictApply.addEventListener('click', () => {
  if (conflict && conflict.picks.every(Boolean)) answerConflicts(conflict.picks as Pick[]);
});
function postponeConflicts() {
  answerConflicts(null);
  toast('لم تتغيّر هذه النقط. سنسألك مرة أخرى عند فتح التطبيق');
}
$('conflictLater').addEventListener('click', postponeConflicts);
el.conflictDlg.addEventListener('cancel', (e) => {
  e.preventDefault();
  postponeConflicts(); // Escape / back
});

let syncRenderTimer: number | undefined;
const syncHost: SyncHost = {
  classes: () => S.classes,
  async addRemoteClass(fileName, bytes) {
    let parsed: MassarFile;
    try {
      parsed = await parseMassar(bytes);
    } catch {
      return null;
    }
    const same = S.classes.find((c) => sameClass(c.parsed, parsed));
    if (same) return same;
    let id = fileName;
    while (S.classes.some((c) => c.id === id)) id = '+' + id;
    const c: ClassState = { id, fileName, bytes, parsed, edits: {}, dirty: false };
    S.classes.push(c);
    if (!S.activeId) S.activeId = id;
    toast(`🔗 وصل من الجهاز الآخر: ${parsed.className || fileName}`);
    save();
    render();
    return c;
  },
  changed() {
    save();
    clearTimeout(syncRenderTimer);
    syncRenderTimer = window.setTimeout(() => {
      render();
      if (S.selRow != null) scrollToRow(S.selRow);
    }, 60);
  },
  ignored: (key) => !!syncSaved?.ignored?.includes(key),
  parse: parseMassar,
  resolve: (c, list) => askConflicts(c as ClassState, list),
  merged: (key) => !!syncSaved?.merged?.includes(key),
  setMerged: (key) => setClassMerged(key, true),
};

async function startSync(link: SyncSaved) {
  const setup = syncSetup();
  if (!setup) return;
  sync?.stop();
  answerConflicts(null);
  syncSaved = link;
  const { FirebaseTransport } = await import('./sync/firebase'); // loaded only when sync is used
  const engine = new SyncEngine(link, new FirebaseTransport(setup.config, setup.emulator), syncHost);
  sync = engine;
  engine.onStatus = (_s, detail) => {
    syncDetail = detail ?? '';
    renderSync();
  };
  renderSync();
  try {
    await engine.start();
  } catch (e: any) {
    toast('🔗 تعذّر الاتصال بالمزامنة: ' + (e?.message ?? e), true);
  }
}

function stopSync() {
  sync?.stop();
  sync = null;
  answerConflicts(null);
  syncSaved = null;
  saveSyncLink();
  renderSync();
}

function renderSync() {
  const s = sync?.status;
  const [label, title] = !sync
    ? ['🔗 ربط', 'ربط الهاتف والحاسوب (مزامنة فورية)']
    : s === 'online'
      ? ['🟢 متزامن', 'متصل: النقط تظهر فوراً على الأجهزة المرتبطة']
      : s === 'offline'
        ? ['🟠 غير متصل', 'لا إنترنت: النقط محفوظة هنا وتُرسل عند عودة الاتصال']
        : s === 'error'
          ? ['🔴 المزامنة', 'خطأ في المزامنة: ' + syncDetail]
          : ['⏳ ربط…', 'جارٍ الاتصال…'];
  const [icon, ...words] = label.split(' ');
  el.syncBtn.innerHTML = `${icon}<span class="xs-hide"> ${esc(words.join(' '))}</span>`; // very narrow phones: icon only
  el.syncBtn.title = title;
  if (el.syncDlg.open) renderSyncDialog();
}

function qrSvg(text: string): string {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 3, scalable: true });
}

function renderSyncDialog() {
  const body = el.syncBody;
  if (!syncSetup()) {
    body.innerHTML = `<h3>🔗 المزامنة</h3><p>المزامنة الفورية غير مفعّلة بعد في هذا الموقع.</p>
      <p class="muted small">في الانتظار يمكنك نقل العمل بملف:</p>
      <button type="button" class="btn ghost" data-sync="send">📤 إرسال كملف</button>`;
    return;
  }
  if (!sync || !syncSaved) {
    body.innerHTML = `<h3>🔗 ربط الهاتف والحاسوب</h3>
      <p>بعد الربط تظهر الأقسام والنقط على الجهازين فوراً.<br>كل شيء مشفّر على جهازك قبل إرساله: لا أحد غيرك يستطيع قراءة الأسماء أو النقط.</p>
      <button type="button" class="btn primary" data-sync="create">إنشاء ربط جديد</button>
      <p class="muted small">أو: لديك رابط ربط من جهاز آخر؟ امسح رمزه بكاميرا هذا الجهاز، أو الصقه هنا:</p>
      <div class="row"><input id="syncPaste" placeholder="https://…#link=…" dir="ltr" /><button type="button" class="btn ghost" data-sync="paste">ربط</button></div>
      <hr><button type="button" class="btn ghost small" data-sync="send">📤 إرسال كملف (بدون إنترنت)</button>`;
    return;
  }
  const url = linkUrl(location.href, syncSaved);
  const s = sync.status;
  body.innerHTML = `<h3>${el.syncBtn.textContent}</h3>
    <p class="muted small">${esc(el.syncBtn.title)}</p>
    <p><b>لربط جهاز آخر</b> (الهاتف): امسح هذا الرمز بكاميرا الهاتف، أو أرسل له الرابط.</p>
    <div class="qr">${qrSvg(url)}</div>
    <div class="row"><input id="syncUrl" readonly dir="ltr" value="${esc(url)}" /><button type="button" class="btn ghost" data-sync="copy">نسخ</button></div>
    <p class="err small">⚠ هذا الرابط هو مفتاح نقطك: لا ترسله إلا لأجهزتك.</p>
    ${s === 'error' ? `<p class="err small">${esc(syncDetail)}</p>` : ''}
    <hr><div class="row">
      <button type="button" class="btn ghost small" data-sync="send">📤 إرسال كملف</button>
      <button type="button" class="btn ghost small" data-sync="unlink">إلغاء الربط على هذا الجهاز</button>
    </div>`;
}

function openSyncDialog() {
  renderSyncDialog();
  if (!el.syncDlg.open) el.syncDlg.showModal();
}

async function linkFrom(text: string, fromUrl = false) {
  const link = parseLink(text);
  if (!link) return toast('رابط الربط غير صالح', true);
  if (syncSaved?.room === link.room) return toast('🔗 هذا الجهاز مرتبط بهذا الرابط من قبل');
  if (!syncSetup()) return toast('المزامنة غير مفعّلة في هذا الموقع', true);
  if (el.syncDlg.open) el.syncDlg.close();
  const msg = syncSaved
    ? 'هذا الجهاز مرتبط برابط آخر. الانتقال إلى هذا الرابط الجديد؟'
    : `🔗 ربط هذا الجهاز ${fromUrl ? 'بالجهاز الذي أرسل الرابط' : ''}؟<br><span class="muted small">ستظهر هنا أقسامه ونقطه، وما تُدخله هنا يظهر هناك.</span>`;
  if (!(await ask(msg))) return;
  await startSync({ ...link });
  saveSyncLink();
  toast('🔗 تمّ الربط');
}

el.syncBtn.addEventListener('click', openSyncDialog);
el.syncDlg.addEventListener('click', async (e) => {
  const t = e.target as HTMLElement;
  if (t === el.syncDlg) return el.syncDlg.close(); // click on the backdrop
  const action = t.closest<HTMLElement>('[data-sync]')?.dataset.sync;
  if (action === 'close') el.syncDlg.close();
  else if (action === 'send') {
    el.syncDlg.close();
    void sendSession();
  } else if (action === 'create') {
    await startSync(newLink());
    saveSyncLink();
    renderSyncDialog();
  } else if (action === 'paste') void linkFrom(($('syncPaste') as HTMLInputElement).value);
  else if (action === 'copy') {
    const inp = $('syncUrl') as HTMLInputElement;
    inp.select();
    navigator.clipboard?.writeText(inp.value).then(() => toast('نُسخ الرابط'), () => document.execCommand('copy'));
  } else if (action === 'unlink') {
    if (!(await ask('إلغاء الربط على هذا الجهاز؟<br><span class="muted small">الأقسام والنقط تبقى هنا، لكن لن تُزامَن بعد الآن.</span>'))) return;
    stopSync();
    openSyncDialog();
  }
});

/** Opened from a scanned QR code / shared link: #link=… */
function linkFromLocation() {
  if (!/link=/.test(location.hash)) return;
  const text = location.hash;
  history.replaceState(null, '', location.pathname + location.search); // keep the key out of history/bookmarks
  void linkFrom(text, true);
}

if (import.meta.env.DEV) {
  (window as any).__sync = () => sync;
  (window as any).__S = S;
  (window as any).__utter = (...alts: string[]) => handleUtterance(alts); // simulate speech
  (window as any).__interim = (t: string) => onInterim(t); // simulate partial speech
  (window as any).__fakeRecognizer = () => {
    // stands in for the Web Speech engine in tests: counts restarts
    const fake = { listening: true, restarts: 0, restart() { fake.restarts++; }, stop() { fake.listening = false; }, start() {}, holdStart() {}, holdEnd() {} };
    recognizer = fake as unknown as Recognizer;
    return fake;
  };
  (window as any).__final = (text: string, confidence = 0) => handleUtterance([text], confidence);
  (window as any).__addOpened = (opened: Opened[]) => addFiles(opened); // open files that come with a handle
  (window as any).__collisions = () => S.classes.map((c) => [c.parsed.className, warnCommandCollisions(c)]);
}

// ---------- new version ----------
watchForUpdate(() => ($('updateBar').hidden = false));
$('updateBtn').addEventListener('click', () => {
  if (S.stats) commitStatsCell(); // a score being typed is kept
  save();
  window.setTimeout(() => location.reload(), 700); // after the autosave
});

// ---------- boot ----------
restore().then(async () => {
  render();
  renderMic(false);
  renderSync();
  if (active()) el.search.focus();
  const saved = await idbGet<SyncSaved | null>('sync').catch(() => null);
  if (saved?.room && saved.key && syncSetup()) void startSync(saved);
  linkFromLocation();
});
window.addEventListener('hashchange', linkFromLocation);
