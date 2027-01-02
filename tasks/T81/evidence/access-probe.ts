import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { LibraryService } from './library/LibraryService.js';
import { createLibraryMcpServer } from './library/libraryMcpServer.js';
import { ProjectService } from './projects/ProjectService.js';

async function call(server: any, name: string, args: any) {
  const config = await server.start();
  try {
    const r = await fetch(config.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...Object.fromEntries((config.headers ?? []).map((h: any) => [h.name, h.value])) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    const raw = await r.text();
    const line = raw.split('\n').map((l) => l.replace(/^data:\s*/, '').trim()).find((l) => l.startsWith('{'))!;
    const p = JSON.parse(line);
    return `${p.result?.isError ? 'REFUSED ' : 'OK '}${p.result?.content?.map((c: any) => c.text).join(' ').slice(0, 260)}`;
  } finally { await server.close(); }
}

it('probe', async () => {
  const root = mkdtempSync(join(tmpdir(), 't81-'));
  const library = new LibraryService(join(root, 'data'));
  const A = '11111111-1111-4111-8111-111111111111';
  const doc = library.saveArtifact({ title: 'Alpha plan', kind: 'doc', content: 'CANARY-A-OUTPUT', authorKind: 'agent', appSessionId: 'worker-a', projectId: A, projectTitle: 'Alpha' } as any);
  const team = library.memory.remember({ scope: 'team', kind: 'fact', text: 'CANARY-A-TEAM memory line', projectId: A, projectTitle: 'Alpha', sourceKind: 'agent' } as any);
  const space = library.memory.remember({ scope: 'workspace', kind: 'fact', text: 'CANARY-OTHER-REPO memory line', workspaceKey: '/other/repo', sourceKind: 'agent' } as any);
  const chat = () => createLibraryMcpServer(library, () => 'chat-1', () => ({ cwd: '/my/repo', title: 'Ordinary chat' }) as any);
  const bot = () => createLibraryMcpServer(library, () => 'bot-1', () => ({ cwd: '/bot', title: 'Bot', everywhere: true }) as any);
  for (const [who, make] of [['ordinary chat', chat], ['Bot', bot]] as const) {
    console.log(who, 'artifact_search:', await call(make(), 'artifact_search', { query: 'Alpha' }));
    console.log(who, 'artifact_read:', await call(make(), 'artifact_read', { id: doc.id }));
    console.log(who, 'memory_search:', await call(make(), 'memory_search', { query: 'CANARY' }));
    console.log(who, 'memory_get team:', await call(make(), 'memory_get', { id: (team as any).entry?.id ?? (team as any).id }));
    console.log(who, 'memory_get other repo:', await call(make(), 'memory_get', { id: (space as any).entry?.id ?? (space as any).id }));
  }
  console.log('ordinary chat memory_retire team:', await call(chat(), 'memory_retire', { id: (team as any).entry?.id ?? (team as any).id, reason: 'probe reason' }));
  (library as any).close?.();
  rmSync(root, { recursive: true, force: true });
});
