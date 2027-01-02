import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { it } from 'node:test';
import { ProjectService } from './projects/ProjectService.js';
import { LibraryService } from './library/LibraryService.js';
const q = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))].toFixed(3);
it('sidecar baseline', async () => {
  const root = mkdtempSync(join(tmpdir(), 't81p-'));
  const library = new LibraryService(join(root, 'data'));
  const ids = Array.from({ length: 20 }, (_, i) => `11111111-1111-4111-8111-1111111111${String(i).padStart(2, '0')}`);
  for (let i = 0; i < 2000; i++) library.saveArtifact({ title: `Doc ${i}`, kind: 'doc', content: `Report number ${i} alpha`, authorKind: 'agent', projectId: ids[i % 20], projectTitle: `P${i % 20}` } as any);
  const search: number[] = [], read: number[] = [];
  const one = library.searchArtifacts({ query: 'alpha', limit: 1 } as any)[0];
  for (let i = 0; i < 300; i++) { let t = performance.now(); library.searchArtifacts({ query: 'alpha', limit: 20 } as any); search.push(performance.now() - t); t = performance.now(); library.readArtifact(one.id); read.push(performance.now() - t); }
  console.log(`2000 artifacts: search p50 ${q(search, .5)} p95 ${q(search, .95)} ms; read p50 ${q(read, .5)} p95 ${q(read, .95)} ms`);
  library.close?.();
  rmSync(root, { recursive: true, force: true });
});
