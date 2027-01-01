import { cpSync, rmSync } from 'node:fs';
import process from 'node:process';

switch (process.argv[2]) {
  case 'main':
    rmSync('dist/chunks', { recursive: true, force: true });
    cpSync('../src/components/computer-use/cursors', 'dist/cursors', { recursive: true });
    break;
  case 'presets':
    rmSync('dist/presets', { recursive: true, force: true });
    cpSync('src/canvas/presets/droidex', 'dist/presets/droidex', { recursive: true });
    break;
  default:
    throw new Error('Expected main or presets.');
}
