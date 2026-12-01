/* Binary <-> text encodings, in strict UTF-8.
   Errors carry a stable `code`: the message itself follows the language. */

import { t } from '../i18n.js';

const fail = (code) => { const e = new Error(t(`codec.${code}`)); e.code = code; throw e; };

export const enc = new TextEncoder();
export const dec = new TextDecoder('utf-8', { fatal: true });

export function bytesToB64(bytes) {
  let bin = '';
  const CHUNK = 0x8000;                      // avoids "too many arguments" on large buffers
  for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(bin);
}

export function b64ToBytes(b64) {
  const clean = b64.replace(/[\r\n\t ]/g, '');
  const std = clean.replace(/-/g, '+').replace(/_/g, '/');
  const padded = std + '='.repeat((4 - (std.length % 4)) % 4);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(padded)) fail('b64Alphabet');
  let bin;
  try { bin = atob(padded); } catch { fail('b64Padding'); }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const textToB64 = (text, url = false) => {
  const b = bytesToB64(enc.encode(text));
  return url ? b.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : b;
};

export const b64ToText = (b) => {
  try { return dec.decode(b64ToBytes(b)); }
  catch (e) { if (e.code) throw e; return fail('badUtf8'); }
};

export const bytesToHex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

export function hexToBytes(hex) {
  const clean = hex.replace(/[\s:.-]/g, '');
  if (clean.length % 2 || /[^0-9a-fA-F]/.test(clean)) fail('badHex');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}
