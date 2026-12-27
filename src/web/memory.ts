// Paměť prohlížeče: rozdělané výměny a kredity. Nic z toho neodchází jinam než do zálohy, kterou si uživatel uloží.
import config from '#config';
import type { Session } from '../core/flow.ts';
import { readInvoice } from '../core/invoice.ts';
import { isId } from '../core/seal.ts';

const NAME = `swap21:${config.network}:`;
const write = (value: unknown, space?: number) => JSON.stringify(value, (_, v: unknown) => (typeof v === 'bigint' ? `${v}n` : v), space);
const read = (text: string): unknown => JSON.parse(text, (_, v: unknown) => (typeof v === 'string' && /^\d{1,16}n$/.test(v) ? BigInt(v.slice(0, -1)) : v));

/** Ať prohlížeč výměny nesmaže sám, když mu dojde místo nebo se na stránku dlouho nikdo nepodívá. Zálohu to nenahradí. */
export const keep = (): void => void navigator.storage?.persist?.().catch(() => {});

export const save = (session: Session): void => localStorage.setItem(`${NAME}s:${session.id}`, write(session));
export function load(id: string): Session | null {
  const text = localStorage.getItem(`${NAME}s:${id}`);
  return text ? (read(text) as Session) : null;
}
export const all = (): Session[] =>
  Object.keys(localStorage).filter((key) => key.startsWith(`${NAME}s:`)).map((key) => read(localStorage.getItem(key)!) as Session).sort((a, b) => b.createdAt - a.createdAt);

/** Hashe faktur ze všech ostatních výměn: stejná faktura se nesmí použít dvakrát. */
export const usedHashes = (except: string): string[] =>
  all().flatMap(({ id, pinned, draft, remote }) => {
    const text = pinned?.invoice ?? (remote.closed ? undefined : draft?.invoice);
    return id === except || !text ? [] : [readInvoice(text, config.network).hash];
  });

export interface Credit { code: string; sats: bigint }
export const credits = (): Credit[] => read(localStorage.getItem(`${NAME}credits`) ?? '[]') as Credit[];
export const addCredit = (credit: Credit): void => localStorage.setItem(`${NAME}credits`, write([...credits(), credit]));
export const dropCredit = (code: string): void => localStorage.setItem(`${NAME}credits`, write(credits().filter((c) => c.code !== code)));

const NOTE = 'Záloha výměny. Nikomu ji neposílej, ani protistraně, ani nám: kdo ji má, může tě o BTC připravit. Jak ji otevřít, i kdyby web nefungoval: https://github.com/twentyone-cz/submarine-swap/blob/main/docs/OBNOVA.md';
export const backupText = (session: Session): string => write({ swap21: NOTE, ...session, backup: true }, 2);
function readBackup(text: string): Session {
  let raw: Session;
  try {
    raw = read(text) as Session;
  } catch {
    throw new Error('soubor nejde přečíst');
  }
  const hex = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
  if (raw?.v !== 1 || !isId(raw.id) || !hex(raw.secretKey) || !hex(raw.linkKey) || typeof raw.offer?.lockSats !== 'bigint' || !raw.remote) throw new Error('tohle není záloha výměny');
  if (raw.network !== config.network) throw new Error('záloha je z jiné sítě');
  return raw;
}
/** Je v souboru opravdu tahle výměna, s klíčem a podmínkami, které platí teď? */
export function checkBackup(text: string, { id, secretKey, pinned }: Session): void {
  const saved = readBackup(text);
  if (saved.id !== id || saved.secretKey !== secretKey) throw new Error('tohle je záloha jiné výměny');
  if (saved.pinned?.invoice !== pinned?.invoice) throw new Error('tohle je starší záloha, ulož si novou a vyber tu');
}
export function restore(text: string): Session {
  const raw = readBackup(text);
  const known = load(raw.id);
  if (known) return known; // co ví prohlížeč, je novější než záloha
  // Záloha vznikla těsně před ukázáním faktury. Jestli se od té doby platilo, ví jen uživatel, ne soubor.
  const session: Session = { ...raw, notify: false, payment: raw.role === 'lightning' && raw.payment === 'not-shown' ? 'unknown' : raw.payment };
  save(session);
  return session;
}
