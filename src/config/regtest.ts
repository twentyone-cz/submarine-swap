import type { Config } from './type.ts';

/** Jen pro testy: dva průzkumníky nahrazuje testovací server. */
export default { network: 'regtest', service: '', easiestBlock: 0x207fffff, explorers: ['/x1', '/x2'], chainEvery: 1 } satisfies Config;
