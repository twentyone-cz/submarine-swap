// Zprávy mezi stranami. Klíč se počítá z kódu výměny, který je v odkazu za znakem #, a ten prohlížeč serveru neposílá:
// server zprávy přenáší, ale nepřečte je a nemůže je ani podvrhnout.
import { base64urlnopad, hex } from '@scure/base';

const bytes = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const encoder = new TextEncoder();

export const newId = (): string => base64urlnopad.encode(bytes(16));
export const newKey = (): string => hex.encode(bytes(32));

const ID = /^[A-Za-z0-9_-]{22}$/;
export const isId = (text: string): boolean => ID.test(text);
export const linkPart = (id: string, key: string): string => `${id}.${base64urlnopad.encode(hex.decode(key))}`;
export function readLinkPart(text: string): { id: string; key: string } | null {
  const [id = '', key = ''] = text.split('.');
  if (!isId(id) || !/^[A-Za-z0-9_-]{43}$/.test(key)) return null;
  try {
    return { id, key: hex.encode(base64urlnopad.decode(key)) };
  } catch {
    return null;
  }
}

/** Znaky, které si v ruce ani po telefonu nikdo nesplete: bez 0/O a 1/I/L. */
const LETTERS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const LENGTH = 12;
export function newCode(): string {
  let code = '';
  while (code.length < LENGTH) for (const byte of bytes(LENGTH)) if (byte < 248 && code.length < LENGTH) code += LETTERS[byte % 31]; // 248 = 8 × 31, všechny znaky stejně často
  return code;
}
/** Kód, jak ho kdo napíše: na velikosti písmen, mezerách a pomlčkách nezáleží. */
export function readCode(text: string): string | null {
  const code = text.toUpperCase().replace(/[\s\u2010-\u2015-]/g, '');
  return code.length === LENGTH && [...code].every((letter) => LETTERS.includes(letter)) ? code : null;
}
export const showCode = (code: string): string => code.replace(/(.{4})(?=.)/g, '$1-');

/**
 * Číslo výměny a klíč ke zprávám z kódu. Server zná jen číslo a zašifrované zprávy, kód by musel hádat: možností je
 * 31^12 a každý pokus stojí 600 000 kol výpočtu.
 */
export async function openCode(code: string): Promise<{ id: string; key: string }> {
  const secret = await crypto.subtle.importKey('raw', encoder.encode(code), 'PBKDF2', false, ['deriveBits']);
  const all = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: encoder.encode('swap21/1/code'), iterations: 600_000 }, secret, 384));
  return { id: base64urlnopad.encode(all.slice(0, 16)), key: hex.encode(all.slice(16)) };
}
/** Co patří do adresy za #. Výměny založené před zavedením kódů mají dlouhý odkaz. */
export const partOf = ({ code, id, linkKey }: { code?: string; id: string; linkKey: string }): string => (code ? showCode(code) : linkPart(id, linkKey));

const importKey = (key: string) => crypto.subtle.importKey('raw', hex.decode(key) as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']);
/** Zpráva platí jen pro svůj swap a svůj druh, jinam ji server přesunout nemůže. */
const context = (id: string, kind: string) => encoder.encode(`swap21/1/${id}/${kind}`);

export async function seal(key: string, id: string, kind: string, value: object): Promise<string> {
  const iv = bytes(12);
  const box = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: context(id, kind) }, await importKey(key), encoder.encode(JSON.stringify(value)));
  return base64urlnopad.encode(new Uint8Array([...iv, ...new Uint8Array(box)]));
}

export async function open(key: string, id: string, kind: string, box: string): Promise<unknown> {
  const all = base64urlnopad.decode(box);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12), additionalData: context(id, kind) }, await importKey(key), all.slice(12));
  return JSON.parse(new TextDecoder().decode(plain));
}
