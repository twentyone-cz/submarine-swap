#!/usr/bin/env node
// Otisky klienta a jejich porovnání. Bez závislostí, aby si ho mohl kdokoli přečíst a pustit.
//   node scripts/manifest.mjs                       vypíše otisky sestavené složky dist
//   node scripts/manifest.mjs https://swap…         stáhne z webu tytéž soubory a porovná je s dist
//   node scripts/manifest.mjs https://swap… soubor  porovná web s otisky z vydání (nic nemusíš sestavovat)
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const DIST = join(import.meta.dirname, '../dist');
const sha = (body) => createHash('sha256').update(body).digest('hex');
const ofDist = () => readdirSync(DIST, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name))
  .map((path) => [relative(DIST, path), sha(readFileSync(path))])
  .sort(([a], [b]) => (a < b ? -1 : 1));

const [site, file] = process.argv.slice(2);
if (!site) {
  for (const [name, hash] of ofDist()) console.log(`${hash}  ${name}`);
} else {
  const wanted = file ? readFileSync(file, 'utf8').trim().split('\n').filter((line) => !line.startsWith('#')).map((line) => line.split(/\s+/).reverse()) : ofDist();
  if (!wanted.some(([name]) => name === 'index.html')) throw new Error('v otiscích chybí index.html');
  const results = await Promise.all(wanted.map(async ([name, hash]) => {
    // Úvodní stránka určuje, co se spustí. Ptáme se na ni stejně jako prohlížeč.
    const answer = await fetch(new URL(name === 'index.html' ? '/' : name, site), { redirect: 'error', cache: 'no-store' });
    return [name, answer.ok && sha(Buffer.from(await answer.arrayBuffer())) === hash];
  }));
  for (const [name, same] of results) console.log(`${same ? 'souhlasí ' : 'NESOUHLASÍ'} ${name}`);
  process.exitCode = results.every(([, same]) => same) ? 0 : 1;
}
