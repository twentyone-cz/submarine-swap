// Zámek na řetězci: jedna taproot adresa a tři cesty ven. Kdo zná hash, oba klíče a dobu, složí si adresu sám,
// takže nikdo nemusí věřit serveru, že mu poslal tu správnou.
//   výběr:   podpis Lightning strany + tajemství z faktury
//   návrat:  podpis on-chain strany, nejdřív LOCK_BLOCKS bloků po potvrzení
//   dohoda:  podpisy obou, kdykoli (vrácení, když platba neprojde)
import { ripemd160 } from '@noble/hashes/legacy.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { hex } from '@scure/base';
import { Address, NETWORK, OutScript, p2tr, Script, TaprootControlBlock, TEST_NETWORK } from '@scure/btc-signer';
import type { Network } from './invoice.ts';
import { LOCK_BLOCKS } from './limits.ts';

export const NETWORKS = { mainnet: NETWORK, signet: TEST_NETWORK, regtest: { ...TEST_NETWORK, bech32: 'bcrt' } } as const;

/** Bod z BIP-341, ke kterému nikdo nezná klíč. Bez něj by adresa mohla mít čtvrtou, skrytou cestu ven. */
const NOBODY = hex.decode('50929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0');

export interface Terms {
  network: Network;
  /** Hash platby z faktury on-chain strany (hex, 32 bajtů). */
  hash: string;
  /** Klíč Lightning strany, která BTC vybírá (hex, x-only). */
  claimKey: string;
  /** Klíč on-chain strany, která BTC zamyká (hex, x-only). */
  refundKey: string;
}

export interface Path {
  script: Uint8Array;
  control: Uint8Array;
}
export interface Contract {
  terms: Terms;
  address: string;
  output: Uint8Array;
  claim: Path;
  refund: Path;
  together: Path;
}

function keyOf(text: string): Uint8Array {
  if (!/^[0-9a-f]{64}$/.test(text)) throw new Error('klíč nemá správný tvar');
  schnorr.utils.lift_x(BigInt(`0x${text}`)); // co není bod na křivce, zavřelo by cestu navždy
  return hex.decode(text);
}

export function contractOf(terms: Terms): Contract {
  if (!/^[0-9a-f]{64}$/.test(terms.hash)) throw new Error('hash nemá správný tvar');
  const claimKey = keyOf(terms.claimKey);
  const refundKey = keyOf(terms.refundKey);
  if (terms.claimKey === terms.refundKey) throw new Error('obě strany mají stejný klíč');

  const claim = Script.encode(['SIZE', 32, 'EQUALVERIFY', 'HASH160', ripemd160(hex.decode(terms.hash)), 'EQUALVERIFY', claimKey, 'CHECKSIG']);
  const refund = Script.encode([LOCK_BLOCKS, 'CHECKSEQUENCEVERIFY', 'DROP', refundKey, 'CHECKSIG']);
  const together = Script.encode([claimKey, 'CHECKSIGVERIFY', refundKey, 'CHECKSIG']);
  const tree = p2tr(NOBODY, [{ script: claim }, [{ script: refund }, { script: together }]], NETWORKS[terms.network], true);
  const path = (script: Uint8Array): Path => {
    const leaf = tree.tapLeafScript?.find(([, found]) => hex.encode(found.subarray(0, -1)) === hex.encode(script));
    if (!leaf) throw new Error('skript není ve stromu');
    return { script, control: TaprootControlBlock.encode(leaf[0]) };
  };
  return { terms, address: tree.address!, output: tree.script, claim: path(claim), refund: path(refund), together: path(together) };
}

/** Výstupní skript pro cílovou adresu. Adresu z jiné sítě odmítne. */
export const outputOf = (network: Network, address: string): Uint8Array => OutScript.encode(Address(NETWORKS[network]).decode(address));
