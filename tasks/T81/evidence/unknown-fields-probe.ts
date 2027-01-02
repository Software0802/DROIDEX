import { mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { ProjectService } from './projects/ProjectService.js';
it('unknown fields', async () => {
  const root = await mkdtemp(join(tmpdir(), 't81u-')); const dir = join(root, 'projects');
  let s = await ProjectService.open(dir, () => {});
  const { id } = await s.create({ name: 'Old', goal: 'g', cwd: root, lead: { provider: 'droid' } } as any);
  await s.rename(id, 'Old 1');
  console.log('files', (await readdir(dir)).join(' '));
  const file = join(dir, id, 'record.json');
  const top = JSON.parse(await readFile(file, 'utf8'));
  top.record.access = { bots: 'none' };
  await writeFile(file, JSON.stringify(top));
  s = await ProjectService.open(dir, () => {});
  console.log('opened with a new outer field:', s.list().map((p) => p.name).join());
  await s.rename(id, 'Old 2');
  const after = JSON.parse(await readFile(file, 'utf8'));
  console.log('after this version saved it:', JSON.stringify(after.preservedUnknownFields ?? after.record.access));
  after.record.lead.role = 'x'; await writeFile(file, JSON.stringify(after));
  let unreadable: any; s = await ProjectService.open(dir, () => {});
  console.log('new field inside lead: listed', s.list().length, 'name', s.list().map((p) => p.name).join());
  // The mirror an even older version edits: the outer field must survive a round trip through it.
  await rm(root, { recursive: true, force: true });
});
