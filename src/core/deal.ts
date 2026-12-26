// Peníze jedné výměny. Počítá si je každý prohlížeč sám; server je jen přeposílá a nemá je jak změnit.

/** Poplatek z částky swapu v miliontinách: 0,21 % celkem za celý swap. */
export const FEE_PPM = 2_100n;

/** Pod touhle částkou by síťový poplatek za výběr ze zámku ukrojil příliš, i když je sazba nízká. */
export const MIN_SATS = 10_000n;
/** Strop není, větší částky jen čekají na víc potvrzení (limits.ts). Tohle je celá zásoba bitcoinu, pojistka proti nesmyslům. */
const SUPPLY = 2_100_000_000_000_000n;
/** Kdo nese poplatek služby. Volí ho ten, kdo výměnu zakládá. */
export type Payer = 'both' | 'onchain' | 'lightning';

export interface Offer {
  /** Kolik se zamyká on-chain. */
  lockSats: bigint;
  payer: Payer;
}

export interface Deal extends Offer {
  /** Celý poplatek služby. Vždy ho platí předem Lightning strana. */
  feeSats: bigint;
  /** Na kolik přesně zní faktura on-chain strany. Její díl poplatku je z faktury odečtený, tak se Lightning straně vrátí. */
  invoiceSats: bigint;
  /** Kolik z poplatku nakonec nese která strana. Síťové poplatky si platí každá sama. */
  onchainShare: bigint;
  lightningShare: bigint;
}

export function dealOf({ lockSats, payer }: Offer): Deal {
  if (lockSats < MIN_SATS || lockSats > SUPPLY) throw new Error('částka je mimo povolené meze');
  const feeSats = (lockSats * FEE_PPM) / 1_000_000n;
  const shares: Record<Payer, bigint> = { both: feeSats / 2n, onchain: feeSats, lightning: 0n };
  const onchainShare = shares[payer];
  if (onchainShare === undefined) throw new Error('není jasné, kdo platí poplatek');
  return { lockSats, payer, feeSats, invoiceSats: lockSats - onchainShare, onchainShare, lightningShare: feeSats - onchainShare };
}
