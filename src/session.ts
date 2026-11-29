/**
 * Move work between devices (phone ⇄ computer) without any server.
 *
 * A "session file" (.json) carries every open class: the original Massar
 * .xlsx bytes, the scores entered so far and the learned names. Send it to
 * yourself (WhatsApp, Telegram, e-mail, Drive…) and open it on the other
 * device: classes that are not open there are added, classes that are open
 * get the incoming scores merged in. On the computer, «💾 حفظ في الملف» then
 * writes everything into the original Excel file.
 *
 * Student data never leaves the user's own devices/apps through this app.
 */
import type { MassarFile } from './xlsx/massar';

export type Edits = Record<string, number | null>; // "G18" -> value (null = cleared)

export interface SessionClass {
  fileName: string;
  bytes: Uint8Array;
  edits: Edits;
  aliases?: Record<string, number>;
}

const APP = 'massar-voice-session';

export function isSessionFileName(name: string): boolean {
  return /\.json$/i.test(name);
}

export function sessionFileName(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `massar-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.json`;
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function packSession(classes: SessionClass[], now = new Date()): string {
  return JSON.stringify({
    app: APP,
    v: 1,
    at: now.toISOString(),
    classes: classes.map((c) => ({ fileName: c.fileName, xlsx: toBase64(c.bytes), edits: c.edits, aliases: c.aliases ?? {} })),
  });
}

/** Throws a readable (Arabic) error when the file is not a session file. */
export function unpackSession(text: string): { at: string; classes: SessionClass[] } {
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('ليس ملف جلسة صالحاً');
  }
  if (data?.app !== APP || !Array.isArray(data.classes)) throw new Error('ليس ملف جلسة من هذا التطبيق');
  if (data.v !== 1) throw new Error('ملف جلسة من إصدار أحدث — حدّث الصفحة');
  const classes: SessionClass[] = data.classes.map((c: any) => {
    if (typeof c?.fileName !== 'string' || typeof c?.xlsx !== 'string') throw new Error('ملف الجلسة تالف');
    const edits: Edits = {};
    for (const [ref, v] of Object.entries(c.edits ?? {})) {
      if (/^[A-Z]{1,3}\d+$/.test(ref) && (v === null || (typeof v === 'number' && Number.isFinite(v)))) edits[ref] = v as number | null;
    }
    const aliases: Record<string, number> = {};
    for (const [k, row] of Object.entries(c.aliases ?? {})) if (typeof row === 'number') aliases[k] = row;
    return { fileName: c.fileName, bytes: fromBase64(c.xlsx), edits, aliases };
  });
  return { at: String(data.at ?? ''), classes };
}

/** Same class = same sheet title (class + subject) and the same students on the same rows. */
export function sameClass(a: MassarFile, b: MassarFile): boolean {
  if (a.className !== b.className || a.subject !== b.subject) return false;
  const rows = new Map(a.students.map((s) => [s.row, s.code || s.name]));
  return b.students.length === a.students.length && b.students.every((s) => rows.get(s.row) === (s.code || s.name));
}

export interface MergeResult {
  edits: Edits;
  added: number; // cells that had no score here
  changed: number; // cells whose score here is replaced
  skipped: number; // refs that don't point at the same student / a score column here
}

/**
 * Merge incoming scores into a local class. The incoming value wins (it is
 * the newer work); local entries the incoming file doesn't mention are kept.
 * Each cell is matched by student (row + Massar code), never blindly.
 */
export function mergeEdits(
  local: { parsed: MassarFile; edits: Edits },
  incoming: { parsed: MassarFile; edits: Edits },
): MergeResult {
  const edits: Edits = { ...local.edits };
  let added = 0, changed = 0, skipped = 0;
  const cols = new Set(local.parsed.exams.map((e) => e.col));
  const byRow = new Map(local.parsed.students.map((s) => [s.row, s]));
  const inByRow = new Map(incoming.parsed.students.map((s) => [s.row, s]));
  for (const [ref, value] of Object.entries(incoming.edits)) {
    const m = /^([A-Z]+)(\d+)$/.exec(ref);
    const st = m && byRow.get(Number(m[2]));
    const inSt = m && inByRow.get(Number(m[2]));
    if (!m || !st || !inSt || !cols.has(m[1]) || (st.code || st.name) !== (inSt.code || inSt.name)) {
      skipped++;
      continue;
    }
    const base = st.scores[m[1]] ?? null;
    const here = ref in edits ? edits[ref] : base;
    if (here === value) continue;
    if (here === null) added++;
    else changed++;
    if (value === base) delete edits[ref];
    else edits[ref] = value;
  }
  return { edits, added, changed, skipped };
}

/** Drop edits that the file already contains (e.g. after reopening a saved file). */
export function pruneEdits(parsed: MassarFile, edits: Edits): Edits {
  const byRow = new Map(parsed.students.map((s) => [s.row, s]));
  const out: Edits = {};
  for (const [ref, v] of Object.entries(edits)) {
    const m = /^([A-Z]+)(\d+)$/.exec(ref);
    const st = m && byRow.get(Number(m[2]));
    if (st && (st.scores[m![1]] ?? null) === v) continue;
    out[ref] = v;
  }
  return out;
}
