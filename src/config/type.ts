import type { Network } from '../core/invoice.ts';

export interface Config {
  network: Network;
  /** Adresa služby. Prázdná = stejná, ze které je stránka. */
  service: string;
  /** Nejsnazší obtížnost bloku, kterou klient uzná jako důkaz (zápis jako v hlavičce bloku). */
  easiestBlock: number;
  /** Veřejné průzkumníky řetězce. Jen pro nouzi, když služba neodpovídá, a jen když to uživatel zvolí. */
  explorers: readonly string[];
  /** Jak často se ptát na řetězec, v sekundách. */
  chainEvery: number;
}

/** Stránka smí mluvit jen se službou a s průzkumníky, spouštět a zobrazovat jen vlastní soubory. */
export function cspOf({ service, explorers }: Config): string {
  const connect = ["'self'", service, ...explorers.filter((url) => url.startsWith('http')).map((url) => new URL(url).origin)].filter(Boolean);
  return ["default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "font-src 'self'", "worker-src 'self'", "manifest-src 'self'", `connect-src ${connect.join(' ')}`, "base-uri 'none'", "form-action 'none'"].join('; ');
}
