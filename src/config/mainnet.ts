import type { Config } from './type.ts';

export default {
  network: 'mainnet',
  service: 'https://swap.twentyone.cz',
  // Čtvrtina obtížnosti bloku 981686 z 26. 12. 2026 (0x17021709). Podvrh jednoho bloku tak stojí v průměru víc než půl BTC.
  easiestBlock: 0x17085c24,
  explorers: ['https://blockstream.info/api', 'https://mempool.space/api', 'https://mempool.guide/api'],
  chainEvery: 20,
} satisfies Config;
