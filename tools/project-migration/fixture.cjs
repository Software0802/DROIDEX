const { DatabaseSync } = require('node:sqlite');
const { LibraryDatabase } = require('../../sidecar/src/library/libraryDatabase.ts');
const { fs, path, sha, hashFile } = require('./files.cjs');

const projectId = '9f51f844-a231-4e69-91f7-7c8caaba30e6';
const otherId = '9f51f844-a231-4e69-91f7-7c8caaba30e7';
const leadId = '1d511673-bf5b-4dbf-a299-0f531a2efd88';
const workerId = '44c97669-70b0-4827-bc23-a3fae3fa85a2';
const repo = '/frozen/repo';
const worktree = '/frozen/worker';

function put(root, name, value) {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  return hashFile(file);
}

function fixture(root, targetProfile = path.join(root, '目标 Project')) {
  const source = path.join(root, 'snapshot');
  const output = path.join(root, 'bundle');
  const specPath = path.join(root, 'inventory.json');
  const oldTitle = 'Discuss /frozen/repo as written';
  const attachment = sha('approved attachment') + '.txt';
  const files = {};
  const file = (name, value) => { files[name] = put(source, 'profile/' + name, value); };
  const sourceRecord = {
    id: projectId, name: 'Synthetic Project', goal: 'Keep the selected work', cwd: repo, hasGit: false,
    lead: { provider: 'codex', appSessionId: leadId },
    tasks: [{ id: 'T1', title: 'Verify the copy', state: 'working',
      workers: [{ id: 'W1', harness: 'codex', label: 'builder', state: 'working',
        appSessionId: workerId, worktree, branch: 'worker' }] }],
    wakes: [{ id: 'soon', kind: 'time', at: 1, note: 'Synthetic due timer' },
      { id: 'pr', kind: 'pull-request', url: 'https://github.com/example/sample/pull/1', note: 'Synthetic PR' }],
    inbox: [{ id: 'queued', kind: 'message', text: 'Synthetic queued wake', at: 1 }],
    waiting: [], createdAt: 1, updatedAt: 2,
  };
  const directory = `projects/${projectId}`;
  const record = put(source, `profile/${directory}/record.json`, {
    formatVersion: 2, projectId, record: sourceRecord,
  });
  put(source, `profile/projects/${otherId}/record.json`, { id: otherId, goal: 'OTHER-PRIVATE' });
  file(`${directory}/PLAN.md`, '# PLAN\ngoal: Keep the selected work\n\n## T1: Verify the copy\n' +
    'owner: builder\norder: 1\ndone when: Open the file\nassumptions: none\n');
  file(`${directory}/TEAM.md`, 'Project memory with a [file](/frozen/repo/notes.md).\n');
  file(`${directory}/tasks/T1/workers/W1/HANDOFF.md`, 'Synthetic handoff\n');
  file('window-appearance-preferences.json', { version: 1, translucent: false, backgroundColor: '#142536' });
  put(source, 'profile/automations.json', { automations: [{ enabled: true, name: 'DO NOT RUN' }] });
  put(source, 'history/bot/bot.json', { bot: { paused: false, home: { queued: ['DO NOT RUN'] } } });
  put(source, 'profile/pr-watches.sqlite', 'SOURCE PR QUEUE');
  put(source, 'profile/agent-secrets.bin', 'SYNTHETIC SECRET STORE');
  put(source, 'profile/remote-access.bin', 'SYNTHETIC PAIRING');
  put(source, 'profile/Cookies', 'SYNTHETIC COOKIE');

  file('chat-attachments/objects/' + attachment, 'approved attachment');
  const attachments = put(source, 'profile/chat-attachments/attachments.json', { version: 1, objects: {
    [attachment]: { state: 'sent', refs: 1, mime: 'text/plain', createdAt: 1, lastReferencedAt: 2 },
    [sha('other') + '.txt']: { state: 'sent', refs: 1, name: 'OTHER-PRIVATE' },
  } });

  const designSystem = { id: 'droidex', version: 1, mode: 'light' };
  file('canvases/board/manifest.json', {
    version: 2, canvasId: 'board', name: 'Selected Canvas', createdAt: 1, updatedAt: 2,
    sequence: 1, layoutSequence: 1, attachedAppSessionIds: [leadId], creation: null,
    designSystemAdherence: 'guide', annotationsVersion: 0, annotations: [], tombstones: [], mutations: [],
    designs: [{ designId: 'd1', name: 'Selected frame', rect: { x: 0, y: 0, width: 400, height: 300 },
      layoutVersion: 1, manifestVersion: 1, revisionId: 'r1', lastWorkingRevisionId: null, designSystem }],
    revisions: [{ revisionId: 'r1', designId: 'd1', sequence: 1, author: { kind: 'user' }, mutationKind: 'create' }],
  });
  file('canvases/board/revisions/r1/revision.json', {
    version: 1, revisionId: 'r1', designId: 'd1', parentRevisionId: null, designSystem, createdAt: 1,
    files: ['index.html'],
  });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1"/></svg>';
  const image = sha(svg);
  file('canvases/board/revisions/r1/files/index.html', `<img src="canvas-asset:${image}">`);
  file(`canvases/board/assets/${image}`, svg);
  file(`canvases/board/assets/${image}.json`,
    { assetId: image, mediaType: 'image/svg+xml', byteLength: svg.length, width: 1, height: 1 });

  const libraryPath = path.join(source, 'profile/library/library.db');
  const library = new LibraryDatabase(libraryPath);
  const addArtifact = library.db.prepare(
    'INSERT INTO artifacts(id, kind, title, mime_type, ext, content_hash, source_path, project_id, created_at, updated_at) ' +
    "VALUES (?, 'doc', ?, 'text/plain', '.txt', ?, ?, ?, 1, 2)",
  );
  const addVersion = library.db.prepare(
    "INSERT INTO artifact_versions(id, artifact_id, version, content_hash, mime_type, ext, created_at) VALUES (?, ?, 1, ?, 'text/plain', '.txt', 1)",
  );
  for (const [id, owner, text] of [['artifact', projectId, 'Project file'], ['other', otherId, 'OTHER-PRIVATE']]) {
    addArtifact.run(id, text, sha(text), repo + '/Library.txt', owner);
    addVersion.run(id + '-v1', id, sha(text));
    const name = `library/objects/${sha(text)}.txt`;
    if (owner === projectId) file(name, text);
    else put(source, 'profile/' + name, text);
  }
  const addMemory = library.db.prepare(
    'INSERT INTO memories(id, scope, kind, text, workspace_key, project_id, created_at, updated_at) ' +
    "VALUES (?, ?, 'fact', ?, ?, ?, 1, 2)",
  );
  addMemory.run('project-memory', 'project', 'Project memory', null, projectId);
  addMemory.run('workspace-memory', 'workspace', 'Workspace memory', repo, null);
  addMemory.run('other-memory', 'project', 'OTHER-PRIVATE', null, otherId);
  library.close();

  const indexPath = path.join(source, 'history/session-index.sqlite');
  const index = new DatabaseSync(indexPath);
  index.exec('CREATE TABLE app_sessions(app_session_id TEXT PRIMARY KEY, provider_session_id TEXT, ' +
    'compacted_from_provider_session_ids TEXT, title TEXT, cwd TEXT, updated_at INTEGER)');
  const insertIndex = index.prepare('INSERT INTO app_sessions VALUES (?, ?, ?, ?, ?, ?)');
  insertIndex.run(leadId, 'provider-new', '["provider-old"]', oldTitle, repo, 5);
  insertIndex.run(workerId, 'provider-missing', '[]', 'Summary only', worktree, 6);
  insertIndex.run(otherId, 'foreign', '[]', 'OTHER-PRIVATE', repo, 7);
  index.close();

  const searchPath = path.join(source, 'history/session-search.sqlite');
  const search = new DatabaseSync(searchPath);
  search.exec('CREATE TABLE session_file_cache(provider_session_id TEXT PRIMARY KEY, summary_json TEXT)');
  search.prepare('INSERT INTO session_file_cache VALUES (?, ?)').run('provider-missing',
    JSON.stringify({ summary: { title: 'Summary only', cwd: worktree, createdAt: 3, updatedAt: 6 } }));
  search.close();

  const transcript = put(source, 'history-export/provider-old.jsonl', [
    { type: 'session_meta', payload: { id: 'provider-old' } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant',
      content: [{ type: 'output_text', text: 'Search for 春天 and keep /frozen/repo in this message' }] } },
    { type: 'response_item', payload: { type: 'function_call', arguments: 'discarded tool payload' } },
  ].map((row) => JSON.stringify(row)).join('\n'));
  const drafts = put(source, 'history-export/project-drafts.json', {
    projectId, entries: [{ appSessionId: workerId, text: 'Draft retained', cwd: worktree, attachments: [attachment] }],
  });
  const spec = {
    version: 1, sourceVersion: 'synthetic', projectId, sourceProfile: '/mac/profile', sourceHistory: '/mac/history',
    targetProfile, workspaces: { [repo]: path.join(root, 'repo'), [worktree]: path.join(root, 'worker') },
    record: { sha256: record }, files, attachments, drafts, canvases: ['board'],
    library: { sha256: hashFile(libraryPath), artifacts: ['artifact'],
      memories: ['project-memory', 'workspace-memory'], workspaceKeys: [repo] },
    history: {
      index: hashFile(indexPath), search: hashFile(searchPath),
      chats: { [leadId]: { segments: [{ providerId: 'provider-old', sha256: transcript }], attachments: [attachment] },
        [workerId]: null },
    },
  };
  put(root, 'inventory.json', spec);
  return { source, output, specPath, spec, sourceRecord, targetProfile, directory, attachment };
}

module.exports = { fixture, leadId, otherId, projectId, put, repo, worktree, workerId };
