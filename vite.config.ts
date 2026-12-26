import { join } from 'node:path';
import { defineConfig } from 'vite';
import mainnet from './src/config/mainnet.ts';
import regtest from './src/config/regtest.ts';
import { cspOf } from './src/config/type.ts';

// Výstup musí být u každého stejný bajt po bajtu: žádné časy, cesty ani názvy z počítače, kde se sestavuje.
export default defineConfig(({ mode }) => {
  const test = mode === 'regtest';
  return {
    root: join(import.meta.dirname, 'src/web'),
    base: './',
    resolve: { alias: { '#config': join(import.meta.dirname, `src/config/${test ? 'regtest' : 'mainnet'}.ts`) } },
    build: {
      outDir: join(import.meta.dirname, test ? '.cache/dist-regtest' : 'dist'),
      emptyOutDir: true,
      target: 'es2023',
      assetsInlineLimit: 0,
      modulePreload: false,
      // Čitelný výstup: kdo si ho stáhne z webu, může ho rovnou číst.
      minify: false,
    },
    plugins: [{ name: 'csp', transformIndexHtml: (html: string) => html.replace('%CSP%', cspOf(test ? regtest : mainnet)) }],
  };
});
