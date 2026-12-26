// Odkud se berou faktury na poplatek. Server má k LNbits jen klíč pro příjem: vystaví fakturu, utratit neumí nic.
export interface FeeSource {
  invoice(sats: number): Promise<string>;
  /** Vystavila by se teď faktura? Nikdy neselže, jen řekne ne. */
  ready(): Promise<boolean>;
}

const DAY = 86_400;
const CHECK_EVERY = 30_000;

/**
 * Když LNbits po startu nenajde LND, přepne se natrvalo na prázdnou peněženku: odpovídá dál, ale faktury nevystaví.
 * Bez pokusu se to poznat nedá, proto se po každém jeho startu vystaví jedna zkušební faktura na 1 sat.
 */
export function lnbits(url: string, invoiceKey: string, { now = Date.now, log = console.error }: { now?: () => number; log?: (line: string) => void } = {}): FeeSource {
  /** Start LNbits (v sekundách dne), od kterého víme, že faktury vystavuje. */
  let proven: number | undefined;
  let last: { at: number; answer: Promise<boolean> } | undefined;
  let quiet = false;

  async function issue(sats: number, memo: string, expiry: number): Promise<string> {
    const answer = await fetch(new URL('/api/v1/payments', url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': invoiceKey },
      body: JSON.stringify({ out: false, amount: sats, unit: 'sat', memo, expiry }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await answer.json().catch(() => ({}))) as { bolt11?: string; payment_request?: string; detail?: unknown };
    if (!answer.ok) throw new Error(`LNbits odpovědělo ${answer.status}${typeof body.detail === 'string' ? `: ${body.detail.slice(0, 120)}` : ''}`);
    const invoice = body.bolt11 ?? body.payment_request;
    if (!invoice) throw new Error('LNbits nevrátilo fakturu');
    return invoice;
  }
  /** LNbits říká, jak dlouho běží, jen jako hodiny do 24, takže start známe s přesností na den. */
  async function startOf(): Promise<number> {
    const answer = await fetch(new URL('/api/v1/health', url), { signal: AbortSignal.timeout(5_000) });
    if (!answer.ok) throw new Error(`LNbits odpovědělo ${answer.status}`);
    const { server_time: time, up_time: up } = (await answer.json()) as { server_time?: number; up_time?: string };
    const [h = NaN, m = NaN, s = NaN] = String(up).split(':').map(Number);
    const start = (Number(time) - h * 3600 - m * 60 - s) % DAY;
    if (!Number.isFinite(start)) throw new Error('LNbits neřeklo, jak dlouho běží');
    return start;
  }
  const same = (a: number, b: number) => Math.min(Math.abs(a - b), DAY - Math.abs(a - b)) <= 2;
  async function check(): Promise<boolean> {
    try {
      const start = await startOf();
      if (proven === undefined || !same(start, proven)) {
        proven = undefined;
        await issue(1, 'Swap: zkouška spojení', 600);
        proven = start;
      }
      quiet = false;
      return true;
    } catch (error) {
      if (!quiet) log(`poplatky nejdou: ${(error as Error).message}`); // jednou za výpadek stačí
      quiet = true;
      return false;
    }
  }

  return {
    async invoice(sats) {
      try {
        return await issue(sats, 'Poplatek za swap', 3600);
      } catch (error) {
        proven = last = undefined; // co platilo, už neplatí: příště se to musí znovu vyzkoušet
        throw error;
      }
    },
    ready() {
      if (!last || now() - last.at >= CHECK_EVERY) last = { at: now(), answer: check() };
      return last.answer;
    },
  };
}
