import { rmSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const dist = new URL('../sidecar/dist/', import.meta.url);

switch (process.argv[2]) {
  case 'main': {
    const packagePath = new URL('../sidecar/package.json', import.meta.url);
    const { build } = createRequire(packagePath)('esbuild');
    rmSync(new URL('chunks', dist), { recursive: true, force: true });
    await build({
      absWorkingDir: fileURLToPath(new URL('.', packagePath)),
      entryPoints: ['src/index.ts'],
      tsconfig: 'tsconfig.json',
      bundle: true,
      splitting: true,
      platform: 'node',
      format: 'esm',
      alias: { 'zod/v3': 'zod', 'jsonc-parser': 'jsonc-parser/lib/esm/main.js' },
      banner: { js: "import{createRequire as __cr}from'module';const require=__cr(import.meta.url);" },
      outdir: 'dist',
      entryNames: 'sidecar',
      chunkNames: 'chunks/[name]-[hash]',
      outExtension: { '.js': '.mjs' },
      logLevel: 'info',
    });
    console.log('Staging sidecar cursor assets.');
    await cp(
      new URL('../src/components/computer-use/cursors', import.meta.url),
      new URL('cursors', dist),
      { recursive: true },
    );
    console.log('Staged sidecar cursor assets.');
    break;
  }
  case 'presets':
    rmSync(new URL('presets', dist), { recursive: true, force: true });
    await cp(
      new URL('../sidecar/src/canvas/presets/droidex', import.meta.url),
      new URL('presets/droidex', dist),
      { recursive: true },
    );
    break;
  default:
    throw new Error('Specify main or presets.');
}
