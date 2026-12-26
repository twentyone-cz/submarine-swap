// Pomůcka testů: složí fakturu s libovolnými, i záměrně špatnými údaji. Podpis je prázdný, ten čtečka nečte.
import { bech32, hex } from '@scure/base';

export const HASH = '11'.repeat(32);
export const NOW = 1_800_000_000;
const digits = (value: number, size: number) => Array.from({ length: size }, (_, i) => Math.floor(value / 32 ** (size - 1 - i)) % 32);
const minimal = (value: number) => digits(value, Math.max(1, Math.ceil(Math.log(value + 1) / Math.log(32))));
export const field = (tag: number, words: number[]) => [tag, ...digits(words.length, 2), ...words];
export const bytes = (tag: number, value: Uint8Array) => field(tag, bech32.toWords(value));
export const number = (tag: number, value: number) => field(tag, minimal(value));
export const features = (...bits: number[]) => {
  const words = new Array<number>(Math.floor(Math.max(...bits) / 5) + 1).fill(0);
  for (const bit of bits) words[words.length - 1 - Math.floor(bit / 5)]! |= 1 << (bit % 5);
  return field(5, words);
};
/** Nápověda trasy; každý skok je jen své zdržení. */
export const route = (...delays: number[]) => bytes(3, Uint8Array.from(delays.flatMap((d) => [...new Array(49).fill(2), d >> 8, d & 255])));

export const base = [bytes(1, hex.decode(HASH)), bytes(16, new Uint8Array(32).fill(3)), bytes(13, new Uint8Array([97])), number(6, 86_400), number(24, 80), features(8, 14, 17)];
export const invoice = (fields = base, amount = '9989500n', chain = 'bc') =>
  bech32.encode(`ln${chain}${amount}`, [...digits(NOW, 7), ...fields.flat(), ...new Array(104).fill(0)], false);
