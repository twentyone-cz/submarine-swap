// Čtení BOLT11 faktury. Přísnější než peněženky: co nejde přečíst jednoznačně, to se odmítne. Kdyby si peněženka
// plátce vyložila fakturu jinak než my, mohl by zaplatit a nedostat tajemství, na kterém visí jeho BTC.
import { bech32, hex } from '@scure/base';

export type Network = 'mainnet' | 'signet' | 'regtest';
const PREFIX: Record<Network, string> = { mainnet: 'bc', signet: 'tbs', regtest: 'bcrt' };

export interface Invoice {
  hash: string;
  msats: bigint;
  /** Unix sekundy. */
  expiresAt: number;
  /** O kolik bloků smí příjemce platbu zdržet: konec cesty a nejdelší nápověda trasy dohromady. */
  delay: number;
}

const TAG = { hash: 1, route: 3, features: 5, expiry: 6, fallback: 9, description: 13, secret: 16, payee: 19, descriptionHash: 23, delay: 24, metadata: 27 };
const KNOWN = new Set(Object.values(TAG));
const REPEATABLE = new Set([TAG.route]);
/** Povinné vlastnosti, kterým rozumíme: onion s proměnnou délkou, payment secret, platba po částech, metadata, trampolína. */
const REQUIRED_OK = new Set([8, 14, 16, 48, 56, 148]);
/** AMP platí pod jinými hashi, než je na faktuře: plátce by tajemství k zámku nikdy nedostal. */
const AMP = [30, 31];

const numberOf = (words: number[]): number => {
  const value = words.reduce((sum, word) => sum * 32 + word, 0);
  if (!Number.isSafeInteger(value)) throw new Error('číslo ve faktuře je příliš velké');
  return value;
};

/** Slova po pěti bitech na bajty; zbylé bity musí být nulové. */
const bytesOf = (words: number[]): Uint8Array => bech32.fromWords(words);

function msatsOf(amount: string): bigint {
  const match = /^([1-9]\d{0,17})([munp]?)$/.exec(amount);
  if (!match) throw new Error('faktura nemá čitelnou částku');
  const value = BigInt(match[1]!);
  const perUnit: Record<string, bigint> = { '': 100_000_000_000n, m: 100_000_000n, u: 100_000n, n: 100n };
  if (match[2] !== 'p') return value * perUnit[match[2]!]!;
  if (value % 10n) throw new Error('částka faktury není v celých milisatoshi');
  return value / 10n;
}

function featuresOf(words: number[]): number[] {
  const bits: number[] = [];
  words.toReversed().forEach((word, i) => {
    for (let bit = 0; bit < 5; bit++) if (word & (1 << bit)) bits.push(i * 5 + bit);
  });
  return bits;
}

/** Součet zdržení na jedné nápovědě trasy. Skok má 51 bajtů: klíč 33, kanál 8, poplatky 4 + 4, zdržení 2. */
function routeDelay(words: number[]): number {
  const bytes = bytesOf(words);
  if (!bytes.length || bytes.length % 51) throw new Error('nápověda trasy je poškozená');
  let sum = 0;
  for (let end = 51; end <= bytes.length; end += 51) sum += bytes[end - 2]! * 256 + bytes[end - 1]!;
  return sum;
}

export function readInvoice(text: string, network: Network): Invoice {
  const clean = text.trim().toLowerCase().replace(/^lightning:/, '');
  if (!/^ln[a-z0-9]{100,4000}$/.test(clean)) throw new Error('tohle není Lightning faktura');
  const { prefix, words } = bech32.decode(clean as `${string}1${string}`, false);
  // Částka začíná číslicí, takže „lnbc…“ a „lnbcrt…“ se nedají splést.
  const parts = /^ln([a-z]+)(\d+[munp]?)$/.exec(prefix);
  if (!parts) throw new Error('faktura musí mít pevnou částku');
  if (parts[1] !== PREFIX[network]) throw new Error('faktura je z jiné sítě');

  const body = words.slice(0, -104); // posledních 104 slov je podpis, ten ověřuje peněženka plátce
  if (body.length < 7) throw new Error('faktura je neúplná');
  const createdAt = numberOf(body.slice(0, 7));

  const fields = new Map<number, number[][]>();
  for (let at = 7; at < body.length; ) {
    if (at + 3 > body.length) throw new Error('faktura je poškozená');
    const tag = body[at]!;
    const size = body[at + 1]! * 32 + body[at + 2]!;
    const data = body.slice(at + 3, at + 3 + size);
    if (data.length !== size) throw new Error('faktura je poškozená');
    if (!KNOWN.has(tag)) throw new Error('faktura obsahuje údaj, kterému nerozumíme');
    if (fields.has(tag) && !REPEATABLE.has(tag)) throw new Error('faktura uvádí stejný údaj dvakrát');
    fields.set(tag, [...(fields.get(tag) ?? []), data]);
    at += 3 + size;
  }
  const one = (tag: number) => fields.get(tag)?.[0];

  const hash = one(TAG.hash);
  if (hash?.length !== 52) throw new Error('ve faktuře chybí hash platby');
  if (one(TAG.secret)?.length !== 52) throw new Error('ve faktuře chybí payment secret');
  if (fields.has(TAG.fallback)) throw new Error('faktura nabízí i platbu on-chain');

  for (const bit of featuresOf(one(TAG.features) ?? [])) {
    if (AMP.includes(bit)) throw new Error('AMP faktura tajemství neprozradí');
    if (bit % 2 === 0 && !REQUIRED_OK.has(bit)) throw new Error('faktura vyžaduje vlastnost, kterou neznáme');
  }

  const final = one(TAG.delay);
  const routes = (fields.get(TAG.route) ?? []).map(routeDelay);
  return {
    hash: hex.encode(bytesOf(hash)),
    msats: msatsOf(parts[2]!),
    expiresAt: createdAt + (one(TAG.expiry) ? numberOf(one(TAG.expiry)!) : 3600),
    delay: (final ? numberOf(final) : 18) + Math.max(0, ...routes),
  };
}
