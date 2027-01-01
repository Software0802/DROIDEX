import { build } from '../../sidecar/node_modules/esbuild/lib/main.js';
import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const fromTask = (path) => fileURLToPath(new URL(path, import.meta.url));
const outdir = fromTask('../../node_modules/.cache/cross-pc-probe/bundles');
const pinnedWs = fromTask('../../sidecar/node_modules/ws/wrapper.mjs');

await build({
  entryPoints: [fromTask('./secure-host.mjs'), fromTask('./secure-client.mjs')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  banner: {
    js: 'import { createRequire as probeRequire } from "node:module"; const require = probeRequire(import.meta.url);',
  },
  outExtension: { '.js': '.mjs' },
  outdir,
  plugins: [
    {
      name: 'bundle-locked-ws',
      setup(builder) {
        builder.onLoad({ filter: /[/\\]gateway\.mjs$/ }, ({ path }) => {
          const source = readFileSync(path, 'utf8');
          // The source gateway also supports standalone ws installs. The Windows
          // fixture carries the same locked dependency as the Mac checkout.
          const start = source.indexOf('import { createRequire }');
          const end = source.indexOf('const prefix = ');
          if (start < 0 || end <= start) throw Error('Expected gateway dependency section missing');
          return {
            contents:
              source.slice(0, start) +
              `import { WebSocket, WebSocketServer } from ${JSON.stringify(pinnedWs)};\n` +
              source.slice(end),
            loader: 'js',
          };
        });
      },
    },
  ],
});
for (const file of ['client.html', 'client.js']) copyFileSync(fromTask(file), join(outdir, file));
