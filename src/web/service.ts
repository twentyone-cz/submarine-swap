// Rozhovor s párovacím serverem. Odpovědi jsou jen podklad: co má váhu, ověřuje klient sám.
import config from '#config';
import type { Answer, Source } from '../core/proven.ts';
import type { Kind } from '../core/messages.ts';

async function call<T>(path: string, body?: object, token?: string): Promise<T> {
  let answer: Response;
  try {
    answer = await fetch(`${config.service}/api${path}`, {
      signal: AbortSignal.timeout(20_000),
      ...(body && { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) } }),
    });
  } catch {
    throw new Error('server se neozývá');
  }
  const said = (await answer.json().catch(() => ({}))) as T & { error?: string };
  if (!answer.ok) throw new Error(said.error ?? 'server odpověděl chybou');
  return said;
}

export interface View { joined: boolean; closed: boolean; feePaid: boolean; messages: Partial<Record<Kind, string>> }

export const status = () => call<{ open: boolean; broken?: 'chain' | 'fees' }>('/status');
export const view = (id: string) => call<View>(`/swaps/${id}`);
export const create = (body: { id: string; lockSats: number; role: string; offer: string }) => call<{ token: string }>('/swaps', body);
export const join = (id: string) => call<{ token: string }>(`/swaps/${id}/join`, {});
export const send = (id: string, token: string, kind: Kind, box: string, script?: string) => call(`/swaps/${id}/messages/${kind}`, { box, ...(script && { script }) }, token);
export const fee = (id: string, token: string, credit?: string) => call<{ paid?: boolean; invoice?: string }>(`/swaps/${id}/fee`, { ...(credit && { credit }) }, token);
export const prove = (id: string, token: string, proof: string) => call(`/swaps/${id}/proof`, { proof }, token);
export const locked = (id: string, token: string) => call<{ done: boolean }>(`/swaps/${id}/locked`, {}, token);
export const pushKey = async () => (await call<{ key: string | null }>('/push')).key;
export const notify = (id: string, token: string, address: string) => call(`/swaps/${id}/notify`, { address }, token);
/** Výměna pro tuhle stranu skončila, už ji nevolat. */
export const quiet = (id: string, token: string) => call(`/swaps/${id}/notify`, { address: null }, token);
export const cancel = (id: string, token: string) => call<{ credit?: string }>(`/swaps/${id}/cancel`, {}, token);

/** Řetězec přes náš server. Odpovědi ověřuje ProvenChain. */
export const chain: Source = {
  lock: (script) => call<Answer>(`/chain/lock/${script}`),
  rate: async () => (await call<{ rate: number }>('/chain/rate')).rate,
  send: async (raw) => void (await call('/chain/send', { raw })),
};
