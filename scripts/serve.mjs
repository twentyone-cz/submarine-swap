#!/usr/bin/env node
// Pustí sestaveného klienta na tomhle počítači, když web nefunguje. Bez závislostí, aby si ho mohl kdokoli přečíst.
//   node scripts/serve.mjs            složka dist
//   node scripts/serve.mjs klient     jiná složka, třeba rozbalené vydání
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, relative, resolve, sep } from 'node:path';

const DIR = resolve(process.argv[2] ?? join(import.meta.dirname, '../dist'));
const PORT = Number(process.env.PORT ?? 8021);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
// Soubory se načtou předem. Nic jiného z disku se poslat nedá.
const files = new Map(readdirSync(DIR, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => {
  const path = join(entry.parentPath, entry.name);
  return [`/${relative(DIR, path).split(sep).join('/')}`, readFileSync(path)];
}));
if (!files.has('/index.html')) throw new Error(`ve složce ${DIR} není sestavený klient`);
createServer((request, response) => {
  const path = (request.url ?? '/').split('?')[0];
  const name = path === '/' ? '/index.html' : path;
  const body = files.get(name);
  response.writeHead(body ? 200 : 404, { 'content-type': (body && TYPES[extname(name)]) ?? 'text/plain; charset=utf-8', 'cache-control': 'no-store' }).end(body ?? 'Tady nic není.');
}).listen(PORT, '127.0.0.1', () => console.log(`Otevři v prohlížeči http://localhost:${PORT} a skonči stiskem Ctrl+C.`));
