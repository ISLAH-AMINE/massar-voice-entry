/**
 * Save back into the ORIGINAL .xlsx file (File System Access API).
 *
 * Chrome / Edge on a computer: files opened with the picker or dropped on the
 * page come with a handle we can write to after the user allows it once.
 * Elsewhere (Android, Firefox, Safari) there is no handle and the app falls
 * back to downloading a copy.
 *
 * Handles can be stored in IndexedDB, so "save" still targets the same file
 * after a page reload (Chrome may ask to allow editing again).
 */

export interface Opened {
  file: File;
  handle?: FileSystemFileHandle;
}

const w = window as any;

/** True when this browser can write back into a file the user opened. */
export function canWriteFiles(): boolean {
  return typeof w.showOpenFilePicker === 'function' && typeof (w.FileSystemFileHandle?.prototype as any)?.createWritable === 'function';
}

const XLSX_TYPES = [
  {
    description: 'Massar Excel',
    accept: { 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'] },
  },
  {
    description: 'جلسة من جهاز آخر',
    accept: { 'application/json': ['.json'] },
  },
];

/** Open files with the system picker (keeps a handle for saving). null = cancelled. */
export async function pickFiles(): Promise<Opened[] | null> {
  try {
    const handles: FileSystemFileHandle[] = await w.showOpenFilePicker({ multiple: true, types: XLSX_TYPES, id: 'massar' });
    // ask for edit permission now, while the click still counts as a user action
    const xlsx = handles.filter((h) => /\.xlsx$/i.test(h.name));
    for (const h of xlsx) await requestWrite(h).catch(() => undefined);
    return Promise.all(
      handles.map(async (h) => ({ file: await h.getFile(), handle: xlsx.includes(h) ? h : undefined })),
    );
  } catch (e: any) {
    if (e?.name === 'AbortError') return null; // user closed the picker
    throw e;
  }
}

/**
 * Files dropped on the page, with handles where the browser provides them.
 * Must be called synchronously inside the drop event (the items expire after).
 */
export function openedFromDrop(dt: DataTransfer): Promise<Opened[]> {
  const items = Array.from(dt.items ?? []).filter((it) => it.kind === 'file');
  const files = Array.from(dt.files ?? []);
  const handlePromises = items.map((it: any) =>
    typeof it.getAsFileSystemHandle === 'function' ? (it.getAsFileSystemHandle() as Promise<any>).catch(() => null) : Promise.resolve(null),
  );
  return Promise.all(handlePromises).then(async (handles) => {
    const out: Opened[] = [];
    for (let i = 0; i < Math.max(handles.length, files.length); i++) {
      const h = handles[i];
      if (h && h.kind === 'file') out.push({ file: await h.getFile(), handle: h });
      else if (files[i]) out.push({ file: files[i] });
    }
    return out;
  });
}

export type WriteAccess = 'granted' | 'denied' | 'needs-click';

async function requestWrite(h: FileSystemFileHandle): Promise<WriteAccess> {
  const opts = { mode: 'readwrite' };
  const anyH = h as any;
  if ((await anyH.queryPermission?.(opts)) === 'granted') return 'granted';
  try {
    return (await anyH.requestPermission?.(opts)) === 'granted' ? 'granted' : 'denied';
  } catch {
    // e.g. «سجل» said by voice: Chrome only asks after a real click
    return 'needs-click';
  }
}

/** Make sure we may write to this file (asks the user if needed). */
export function ensureWritable(h: FileSystemFileHandle): Promise<WriteAccess> {
  return requestWrite(h);
}

export async function readHandle(h: FileSystemFileHandle): Promise<Uint8Array> {
  return new Uint8Array(await (await h.getFile()).arrayBuffer());
}

/** Replace the file's contents. Chrome writes to a temp file and swaps it in on close. */
export async function writeHandle(h: FileSystemFileHandle, bytes: Uint8Array): Promise<void> {
  const writable = await (h as any).createWritable({ keepExistingData: false });
  try {
    await writable.write(bytes);
    await writable.close();
  } catch (e) {
    await writable.abort?.().catch(() => undefined); // leave the original untouched
    throw e;
  }
}

export function sameBytes(a: Uint8Array | undefined, b: Uint8Array | undefined): boolean {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Human message for a failed write. */
export function writeErrorMessage(e: any): string {
  const name = e?.name ?? '';
  if (name === 'NoModificationAllowedError' || name === 'InvalidStateError' || name === 'NotReadableError')
    return 'تعذّر الحفظ: الملف مفتوح في برنامج آخر (Excel؟). أغلقه ثم احفظ من جديد.';
  if (name === 'NotFoundError') return 'تعذّر الحفظ: الملف نُقل أو حُذف. افتحه من جديد.';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'تعذّر الحفظ: لم يُسمح بتعديل الملف.';
  if (name === 'QuotaExceededError') return 'تعذّر الحفظ: لا توجد مساحة كافية على القرص.';
  return 'تعذّر الحفظ: ' + (e?.message ?? e);
}
