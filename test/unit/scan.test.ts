import { expect, test } from 'vitest';
import { fromQr } from '../../src/core/scan.ts';

test('z QR se vezme jen to, co patří do pole', () => {
  const bech = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
  for (const text of [bech, ` ${bech}\n`, `bitcoin:${bech}`, `BITCOIN:${bech.toUpperCase()}?amount=0.001&label=x`, `bitcoin:${bech}?lightning=LNBC1ABC`]) expect(fromQr(text, 'address')).toBe(bech);
  expect(fromQr('bitcoin:3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy?amount=1', 'address')).toBe('3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy');
  for (const text of ['lnbc1abc', 'LIGHTNING:LNBC1ABC', 'lightning:lnbc1abc', `bitcoin:${bech}?amount=1&lightning=LNBC1ABC`]) expect(fromQr(text, 'invoice')).toBe('lnbc1abc');
  expect(fromQr('https://swap.twentyone.cz/#K7QD-M3XA-9FTP', 'code')).toBe('https://swap.twentyone.cz/#K7QD-M3XA-9FTP');
});
