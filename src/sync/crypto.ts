/**
 * End-to-end encryption for sync.
 *
 * A "link" = random room id + random AES-256 key, shared between the user's
 * devices through a QR code / link whose secret part sits in the URL #fragment
 * (never sent to any server, not even GitHub Pages). Everything written to the
 * database is AES-GCM encrypted with that key, so the database only ever holds
 * unreadable text: no names, no scores, no class names.
 */
import type { MassarFile } from '../xlsx/massar';

export interface LinkInfo {
  room: string; // 128-bit random, base64url
  key: string; // 256-bit random, base64url
}

const PREFIX = 'link=';

export function b64urlEncode(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlDecode(s: string): Uint8Array {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}

const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));

export function newLink(): LinkInfo {
  return { room: b64urlEncode(rand(16)), key: b64urlEncode(rand(32)) };
}

/** URL that links another device (open it, or scan it as a QR code). */
export function linkUrl(base: string, link: LinkInfo): string {
  return `${base.split('#')[0]}#${PREFIX}${link.room}.${link.key}`;
}

/** Read a link from a URL / hash / pasted text. null = not a link. */
export function parseLink(text: string): LinkInfo | null {
  const m = /link=([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})/.exec(text);
  if (!m) return null;
  try {
    if (b64urlDecode(m[1]).length !== 16 || b64urlDecode(m[2]).length !== 32) return null;
  } catch {
    return null;
  }
  return { room: m[1], key: m[2] };
}

export class Cipher {
  private constructor(private key: CryptoKey, private raw: Uint8Array) {}

  static async create(link: LinkInfo): Promise<Cipher> {
    const raw = b64urlDecode(link.key);
    const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
    return new Cipher(key, raw);
  }

  async encrypt(value: unknown): Promise<string> {
    const iv = rand(12);
    const data = new TextEncoder().encode(JSON.stringify(value));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this.key, data));
    const out = new Uint8Array(iv.length + ct.length);
    out.set(iv);
    out.set(ct, iv.length);
    return b64urlEncode(out);
  }

  /** Throws if the text was not written with this key (or was tampered with). */
  async decrypt<T>(text: string): Promise<T> {
    const bytes = b64urlDecode(text);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, this.key, bytes.subarray(12));
    return JSON.parse(new TextDecoder().decode(pt)) as T;
  }

  /**
   * Opaque, stable database key for a class: the same class gives the same key
   * on every linked device, but the class name can't be read from it.
   */
  async classKey(parsed: MassarFile): Promise<string> {
    const ident = ['class', parsed.className, parsed.subject, ...parsed.students.map((s) => `${s.row}:${s.code || s.name}`)].join('|');
    const data = new Uint8Array([...this.raw, ...new TextEncoder().encode(ident)]);
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    return b64urlEncode(hash.subarray(0, 15)); // 20 chars, no '.', '#', '$', '[', ']', '/'
  }

  /** Opaque database key for a cell ("I18" → random-looking, stable). */
  async cellKey(ref: string): Promise<string> {
    const data = new Uint8Array([...this.raw, ...new TextEncoder().encode('cell|' + ref)]);
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    return b64urlEncode(hash.subarray(0, 12));
  }
}
