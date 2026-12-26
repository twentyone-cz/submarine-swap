import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hex } from '@scure/base';
import { expect, test } from 'vitest';
import type { Seen } from '../../src/core/chain.ts';
import { isReplaced, planOf, type Remote, type Session } from '../../src/core/flow.ts';
import { LOCK_BLOCKS } from '../../src/core/limits.ts';
import type { Role } from '../../src/core/messages.ts';
import { base, bytes, invoice, NOW } from './make.ts';

const secret = new Uint8Array(32).fill(7);
const text = invoice([bytes(1, sha256(secret)), ...base.slice(1)], '9989500n', 'bcrt');
const sk = { onchain: '02'.repeat(32), lightning: '01'.repeat(32) };
const pk = (role: Role) => hex.encode(schnorr.getPublicKey(hex.decode(sk[role])));
const TO = 'bcrt1qw508d6qejxtdg4y5r3zarvary0c5xw7kygt080';

const remote: Remote = {
  joined: true, closed: false, feePaid: true,
  key: { claimKey: pk('lightning') },
  terms: { refundKey: pk('onchain'), invoice: text, returnTo: TO },
};
const session = (role: Role, change: Partial<Session> = {}, far: Partial<Remote> = {}): Session => ({
  v: 1, id: 'x'.repeat(22), network: 'regtest', role, creator: true, linkKey: '00'.repeat(32), token: '', secretKey: sk[role], createdAt: NOW, backup: true, payment: 'not-shown',
  offer: { lockSats: 1_000_000n, payer: 'both' },
  ...(role === 'lightning' ? { claimTo: TO } : {}),
  pinned: { invoice: text, peerKey: pk(role === 'onchain' ? 'lightning' : 'onchain'), returnTo: TO },
  remote: { ...remote, ...far },
  ...change,
});
const address = planOf(session('onchain'), null, NOW).contract!.address;
const agrees = { address, at: NOW };
const lock = (confirmations: number, change: Partial<Seen> & { sats?: bigint } = {}): Seen => {
  const { contract } = planOf(session('onchain'), null, NOW);
  const sats = change.sats ?? 1_000_000n;
  return { coin: { txid: 'aa'.repeat(32), vout: 0, sats }, lock: { output: contract!.output, sats, confirmations, since: confirmations ? NOW : null }, spent: null, ...change };
};
const spent = (how: 'claim' | 'refund' | 'return', confirmations = 1) => ({ how, txid: 'bb'.repeat(32), confirmations });
const step = (s: Session, seen: Seen | null = null, now = NOW, used: string[] = []) => planOf(s, seen, now, used).step;

test('obě strany si nezávisle složí stejnou adresu', () => {
  expect(planOf(session('lightning'), null, NOW).contract!.address).toBe(address);
});

test('cesta Lightning strany', () => {
  const s = (change: Partial<Session> = {}, far: Partial<Remote> = {}) => session('lightning', change, far);
  const { key: _, ...noKey } = remote;
  const { terms: __, ...noTerms } = remote;
  expect(step(s({}, { joined: false }))).toBe('invite');
  expect(step(s({}, { feePaid: false }))).toBe('fee');
  expect(step(s({ remote: noKey }))).toBe('fee');
  expect(step({ ...s({ remote: noTerms }), pinned: undefined } as unknown as Session)).toBe('await-terms');
  expect(step(s())).toBe('agree');
  expect(step(s({}, { agrees }))).toBe('await-lock');
  expect(step(s({}, { agrees }), lock(0))).toBe('await-confirmation');
  expect(step(s({}, { agrees }), lock(1))).toBe('pay');
  expect(step(s({ payment: 'unknown' }, { agrees }), lock(1))).toBe('pay');
  expect(step(s({ payment: 'paid', proof: hex.encode(secret) }, { agrees }), lock(1))).toBe('claim');
  expect(step(s({ payment: 'paid' }, { agrees }), lock(1, { spent: spent('claim', 0) }))).toBe('claiming');
  expect(step(s({ payment: 'paid' }, { agrees }), lock(1, { spent: spent('claim') }))).toBe('done');
});

test('Lightning strana neplatí a BTC vrátí, když se platit nemá', () => {
  const s = session('lightning', {}, { agrees });
  expect(step(s, lock(1, { sats: 999_999n }))).toBe('release');
  expect(step(s, lock(37))).toBe('release'); // zmeškané okno
  expect(step(s, lock(1), NOW + 86_400)).toBe('release'); // prošlá faktura
  expect(step(session('lightning', {}, { agrees, closed: true }), lock(1))).toBe('release');
  expect(step(s, lock(0, { sats: 999_999n }))).toBe('await-confirmation'); // nepotvrzené se nepodepisuje
});

test('jakmile byla faktura ukázaná, vrácení se samo nepodepíše', () => {
  const s = (payment: Session['payment']) => session('lightning', { payment }, { agrees });
  expect(step(s('unknown'), lock(37))).toBe('resolve');
  expect(step(s('unknown'), lock(1), NOW + 86_400)).toBe('resolve');
  expect(step(session('lightning', { payment: 'unknown' }, { agrees, closed: true }), lock(1))).toBe('pay');
  expect(step(s('failed'), lock(1))).toBe('release');
  expect(step(s('failed'), lock(0))).toBe('release'); // zrušeno po dohodě, podepíše se až po potvrzení
});

test('doklad má přednost i po podepsaném vrácení', () => {
  const returns = { txid: 'aa'.repeat(32), vout: 0, feeRate: 1, signature: '00'.repeat(64) };
  expect(step(session('lightning', {}, { agrees, returns }), lock(1))).toBe('released');
  expect(step(session('lightning', { payment: 'paid', proof: hex.encode(secret) }, { agrees, returns }), lock(1))).toBe('claim');
});

test('server nevyláká podpis k vrácení a pak ještě platbu', () => {
  expect(step(session('lightning', {}, { agrees, closed: true }), lock(1))).toBe('release');
  expect(step(session('lightning', { released: true }, { agrees, closed: false }), lock(1))).toBe('release'); // ne „pay“
});

test('neprokázané vrácení Lightning stranu od výběru neodradí', () => {
  const s = session('lightning', { payment: 'paid', proof: hex.encode(secret) }, { agrees });
  expect(step(s, lock(5, { spent: spent('refund', 0) }))).toBe('claim');
  expect(step(s, lock(5, { spent: spent('return', 0) }))).toBe('claim');
  expect(step(s, lock(LOCK_BLOCKS + 100, { spent: spent('refund', 1) }))).toBe('late');
});

test('dohodnuté podmínky už nikdo nevymění', () => {
  const swapped = { refundKey: pk('onchain'), invoice: invoice([bytes(1, new Uint8Array(32).fill(5)), ...base.slice(1)], '9989500n', 'bcrt'), returnTo: TO };
  expect(planOf(session('lightning', {}, { agrees, terms: swapped }), null, NOW).contract!.address).toBe(address);
  expect(planOf(session('onchain', {}, { agrees, key: { claimKey: pk('onchain') } }), null, NOW).contract!.address).toBe(address);
});

test('Lightning strana odmítne nevhodnou fakturu dřív, než se zamyká', () => {
  const fresh = (inv: string) => ({ ...session('lightning', {}, { terms: { ...remote.terms!, invoice: inv } }), pinned: undefined }) as unknown as Session;
  expect(step(fresh(text))).toBe('agree');
  expect(planOf(fresh(invoice(base, '9989510n', 'bcrt')), null, NOW)).toMatchObject({ step: 'bad-terms', why: ['faktura nezní na domluvenou částku'] });
  expect(step(fresh(text), null, NOW + 86_400 - 3_600)).toBe('agree');
  expect(step(fresh(text), null, NOW + 86_400 - 30 * 60)).toBe('bad-terms');
  expect(step(fresh(`lnbcrt${'q'.repeat(200)}`))).toBe('bad-terms');
});

test('cesta on-chain strany', () => {
  const s = (change: Partial<Session> = {}, far: Partial<Remote> = {}) => session('onchain', change, far);
  expect(step(s({}, { joined: false }))).toBe('invite');
  expect(step(s({}, { feePaid: false }))).toBe('await-fee');
  expect(step({ ...s(), pinned: undefined } as unknown as Session)).toBe('terms');
  expect(step(s())).toBe('await-agree');
  expect(step(s({ backup: false }, { agrees }))).toBe('backup');
  expect(step(s({}, { agrees }))).toBe('lock');
  expect(step(s({}, { agrees }), lock(0))).toBe('await-confirmation');
  expect(step(s({}, { agrees }), lock(1))).toBe('await-payment');
  expect(step(s({}, { agrees }), lock(LOCK_BLOCKS - 1))).toBe('await-payment');
  expect(step(s({}, { agrees }), lock(LOCK_BLOCKS))).toBe('refund');
  expect(step(s({}, { agrees }), lock(1, { spent: spent('claim', 0) }))).toBe('done');
  expect(step(s({}, { agrees }), lock(1, { spent: spent('return') }))).toBe('returned');
});

test('on-chain strana nedostane adresu, když by posílala do prázdna', () => {
  const s = (far: Partial<Remote>) => session('onchain', {}, far);
  expect(step(s({ agrees: { ...agrees, address: TO } }))).toBe('stale');
  expect(step(s({ agrees }), null, NOW + 3_601)).toBe('stale');
  expect(step(s({ agrees, closed: true }))).toBe('closed');
  expect(step(s({ agrees }), null, NOW, [hex.encode(sha256(secret))])).toBe('stale'); // faktura už byla v jiném swapu
});

test('po lhůtě jde BTC vrátit i bez serveru a bez protistrany', () => {
  expect(step(session('onchain', {}, { agrees, closed: true }), lock(LOCK_BLOCKS + 500), NOW + 30 * 86_400)).toBe('refund');
});

test('kdo zaplatil a nevybral včas, dozví se to', () => {
  expect(step(session('lightning', { payment: 'paid' }, { agrees }), lock(LOCK_BLOCKS + 100, { spent: spent('refund') }))).toBe('late');
});

test('předem připravená faktura odejde sama, jen když po zaplacení poplatku ještě dost dlouho platí', () => {
  const s = (far: Partial<Remote> = {}) => {
    const { terms: _, ...rest } = remote;
    const { pinned: __, ...mine } = session('onchain', { draft: { invoice: text, returnTo: TO } });
    return { ...mine, remote: { ...rest, ...far } };
  };
  expect(step(s({ feePaid: false }))).toBe('await-fee');
  expect(step(s())).toBe('offer');
  expect(step(s({ closed: true }))).toBe('closed');
  // Faktura platí den, na zámek je potřeba 40 minut a čtvrthodina navíc.
  const last = NOW + 86_400 - 55 * 60;
  expect(step(s(), null, last)).toBe('offer');
  expect(planOf(s(), null, last + 1)).toMatchObject({ step: 'terms', why: ['faktura by mohla vypršet dřív, než se zámek potvrdí'] });
  expect(planOf(s(), null, NOW, [hex.encode(sha256(secret))])).toMatchObject({ step: 'terms', why: ['tahle faktura už byla použita'] });
});

test('vyměněnou fakturu Lightning strana přijme, jen dokud její souhlas neplatí', () => {
  const other = { ...remote.terms!, invoice: 'jiná' };
  const s = (change: Partial<Session> = {}, far: Partial<Remote> = {}) => isReplaced(session('lightning', change, { terms: other, ...far }));
  expect(s()).toBe(true);
  expect(s({}, { agrees })).toBe(false);
  for (const payment of ['unknown', 'paid', 'failed'] as const) expect(s({ payment })).toBe(false);
  expect(s({}, { terms: remote.terms! })).toBe(false);
  expect(isReplaced(session('onchain', {}, { terms: other }))).toBe(false);
});
