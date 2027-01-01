import { cpSync, rmSync } from 'node:fs';

const dist = new URL('../sidecar/dist/', import.meta.url);

switch (process.argv[2]) {
  case 'clean-chunks':
    rmSync(new URL('chunks', dist), { recursive: true, force: true });
    break;
  case 'cursors':
    cpSync(
      new URL('../src/components/computer-use/cursors', import.meta.url),
      new URL('cursors', dist),
      { recursive: true },
    );
    break;
  case 'presets':
    rmSync(new URL('presets', dist), { recursive: true, force: true });
    cpSync(
      new URL('../sidecar/src/canvas/presets/droidex', import.meta.url),
      new URL('presets/droidex', dist),
      { recursive: true },
    );
    break;
  default:
    throw new Error('Specify clean-chunks, cursors, or presets.');
}
