// Důkaz, že transakce je v bloku, ověřený v prohlížeči. Data přes nás posílá server, ale věřit mu není potřeba:
// podvrhnout hlavičku znamená vytěžit ji, a to stojí řádově víc, než kolik je v jednom zámku.
import { sha256 } from '@noble/hashes/sha2.js';
import { hex } from '@scure/base';
import { RawTx } from '@scure/btc-signer';

const twice = (bytes: Uint8Array): Uint8Array => sha256(sha256(bytes));
const flipped = (bytes: Uint8Array): Uint8Array => bytes.slice().reverse();
const join = (a: Uint8Array, b: Uint8Array): Uint8Array => {
  const both = new Uint8Array(64);
  both.set(a);
  both.set(b, 32);
  return both;
};
const number = (bytes: Uint8Array): bigint => BigInt(`0x${hex.encode(flipped(bytes))}`);

export interface Parsed {
  txid: string;
  inputs: { txid: string; vout: number; witness: Uint8Array[] }[];
  outputs: { script: Uint8Array; sats: bigint }[];
}
export function readTx(raw: string): Parsed {
  const tx = RawTx.decode(hex.decode(raw));
  const body = RawTx.encode({ ...tx, segwitFlag: false, witnesses: undefined });
  // Transakce o 64 bajtech se v Merkleově stromu nedá odlišit od vnitřního uzlu.
  if (body.length === 64) throw new Error('transakce má podezřelou velikost');
  return {
    txid: hex.encode(flipped(twice(body))),
    inputs: tx.inputs.map((input, i) => ({ txid: hex.encode(input.txid), vout: input.index, witness: tx.witnesses?.[i] ?? [] })),
    outputs: tx.outputs.map((output) => ({ script: output.script, sats: output.amount })),
  };
}

export const HEADER = 80;
/** Cíl těžby zapsaný v hlavičce: čím menší číslo, tím dražší blok. */
export function targetOf(bits: number): bigint {
  const size = bits >>> 24;
  const digits = bits & 0x7fffff;
  if (bits & 0x800000 || size < 3 || size > 32) throw new Error('hlavička bloku má nesmyslnou obtížnost');
  return BigInt(digits) << BigInt(8 * (size - 3));
}

/** Ověří řadu na sebe navazujících hlaviček. Vrátí kořen a čas té první a počet hlaviček, tedy potvrzení. */
export function readHeaders(raw: string, easiest: bigint): { root: Uint8Array; time: number; count: number } {
  const bytes = hex.decode(raw);
  if (!bytes.length || bytes.length % HEADER) throw new Error('hlavičky bloků nejsou celé');
  let previous: Uint8Array | undefined;
  for (let at = 0; at < bytes.length; at += HEADER) {
    const header = bytes.subarray(at, at + HEADER);
    const target = targetOf(new DataView(header.buffer, header.byteOffset).getUint32(72, true));
    if (target > easiest) throw new Error('hlavička bloku je příliš levná');
    const hash = twice(header);
    if (number(hash) > target) throw new Error('hlavička bloku není vytěžená');
    if (previous && hex.encode(previous) !== hex.encode(header.subarray(4, 36))) throw new Error('hlavičky bloků nenavazují');
    previous = hash;
  }
  return { root: bytes.slice(36, 68), time: new DataView(bytes.buffer, bytes.byteOffset).getUint32(68, true), count: bytes.length / HEADER };
}

/** Leží transakce v bloku s tímhle kořenem? */
export function isInBlock(txid: string, branch: readonly string[], position: number, root: Uint8Array): boolean {
  if (branch.length > 20 || !Number.isInteger(position) || position < 0 || position >= 2 ** branch.length) return false;
  let node = flipped(hex.decode(txid));
  let at = position;
  for (const sibling of branch) {
    const other = flipped(hex.decode(sibling));
    if (other.length !== 32) return false;
    node = twice(at & 1 ? join(other, node) : join(node, other));
    at >>= 1;
  }
  return hex.encode(node) === hex.encode(root);
}
