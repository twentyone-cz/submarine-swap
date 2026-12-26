// Co z naskenovaného QR patří do pole. Peněženky do kódu dávají i předponu, částku nebo adresu a fakturu dohromady.
export type Wanted = 'address' | 'invoice' | 'code';

export function fromQr(text: string, wanted: Wanted): string {
  const raw = text.trim();
  if (wanted === 'code') return raw;
  if (wanted === 'invoice') {
    const inside = /[?&]lightning=([a-z0-9]+)/i.exec(raw)?.[1];
    return (inside ?? raw.replace(/^lightning:(\/\/)?/i, '')).toLowerCase();
  }
  const address = raw.replace(/^bitcoin:(\/\/)?/i, '').replace(/\?.*$/s, '');
  // QR mívá adresu velkými písmeny, protože je pak menší. U starších adres na velikosti písmen záleží.
  return /^(bc|tb|bcrt)1/i.test(address) ? address.toLowerCase() : address;
}
