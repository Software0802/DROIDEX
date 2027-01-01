const { PROJECT_STORAGE_FORMAT_VERSION, effectiveDowngradeProtection, recordFingerprint } = require('../../sidecar/src/projects/projectIsolation.ts');
const { check, checkText, copy, digest, exists, hashFile, read, sha, within, write, writeJson } = require('./files.cjs');
const { rebind } = require('./paths.cjs');
const { migrateHistory, migrateLibrary, STORES } = require('./stores.cjs');

const projectFile = /^(?:(?:PLAN|TEAM|LEAD)\.md|tasks\/T[1-9]\d*\/(?:workers\/W[1-9]\d*\/)?(?:BRIEF|HANDOFF)\.md|notes\/[a-z0-9-]{1,64}\.md)$/;
const textFile = /\.(?:md|txt|json|jsonl|html|css|js|jsx|ts|tsx|svg|csv|tsv|xml|yaml|yml|toml)$/i;
const identifier = /^[a-zA-Z0-9_-]{1,128}$/;

function frozenJson(file, expected, scan = true) {
  const bytes = read(file);
  check(digest.test(expected) && sha(bytes) === expected, 'Frozen JSON hash mismatch');
  if (scan) checkText(bytes.toString('utf8'));
  return JSON.parse(bytes.toString('utf8'));
}

function documentation(text, move) {
  // Only Markdown link addresses are rewritten. Command examples and old
  // messages may quote the original path verbatim.
  return text.replace(/\]\(<(\/[^>\r\n]+)>\)|\]\((\/[^\s)]+)\)/g,
    (_link, wrapped, bare) => `](<${move(wrapped ?? bare).replaceAll('\\', '/')}>)`);
}

function heldRecord(record, move) {
  const next = structuredClone(record);
  for (const key of [
    'cleanupAuthorization', 'unattended', 'access', 'worktreeRegistrations', 'leadSegment',
    'leadDelivery', 'earlierLeads', 'heldLead', 'reportFollowUps', 'dispatch',
  ]) delete next[key];
  delete next.lead.appSessionId;
  next.archivedAt ??= Date.now();
  next.paused = true;
  next.autoCleanup = false;
  next.autoApprove = false;
  next.wakes = [];
  next.inbox = [];
  next.waiting = [];
  for (const task of next.tasks) {
    delete task.rescue;
    if (['working', 'queued', 'waiting on you'].includes(task.state)) task.state = 'paused';
    for (const worker of task.workers) {
      for (const key of [
        'appSessionId', 'assignmentId', 'pendingStart', 'commandGrants', 'remoteCleanup',
        'pendingQuestion', 'queuedLaunch', 'queuedAt', 'ports',
      ]) delete worker[key];
      if (['working', 'queued', 'waiting on you'].includes(worker.state)) worker.state = 'paused';
      if (worker.cleanup?.state === 'removing')
        worker.cleanup = { state: 'kept', reason: 'Checkout migrated from a frozen snapshot' };
    }
  }
  return rebind(next, move);
}

function projectChats(record) {
  const sessions = [
    record.lead.appSessionId,
    ...(record.earlierLeads ?? []).map(({ appSessionId }) => appSessionId),
    ...record.tasks.flatMap((task) => [
      task.rescue?.appSessionId,
      ...task.workers.flatMap((worker) => [worker.appSessionId, worker.pendingStart?.previous?.appSessionId]),
    ]),
  ].filter(Boolean);
  check(sessions.every((id) => identifier.test(id)), 'Unsupported Project chat ID');
  return new Set(sessions);
}

function saveProject(source, target, spec, move, selectedJson) {
  const directory = `projects/${spec.projectId}`;
  const legacy = spec.record.legacy === true;
  const payload = selectedJson(legacy ? 'profile/projects/records.json' : `profile/${directory}/record.json`,
    spec.record.sha256, !legacy);
  const record = legacy ? payload.filter(({ id }) => id === spec.projectId) : [payload.record ?? payload];
  check(record.length === 1 && record[0].id === spec.projectId, 'Project record is missing or ambiguous');
  const saved = record[0];
  check(legacy || payload.formatVersion === undefined || [1, PROJECT_STORAGE_FORMAT_VERSION].includes(payload.formatVersion),
    'Unsupported Project record version');
  check(!payload.projectId || payload.projectId === spec.projectId, 'Project record envelope has a different owner');
  check(!payload.preservedUnknownFields, 'Review preserved Project fields in their original app version first');
  check(Array.isArray(saved.tasks) && saved.lead && typeof saved.cwd === 'string' && saved.cwd,
    'Invalid Project record');
  check(!spec.legacyTarget || legacy, 'Use an original legacy snapshot for a legacy target');

  const recordOnTarget = heldRecord(saved, move);
  const guard = effectiveDowngradeProtection(recordOnTarget) ?? payload.downgradeGuard;
  if (spec.legacyTarget) {
    check(!guard, 'Project requires the current storage writer');
    writeJson(target, 'projects/records.json', [recordOnTarget]);
  } else {
    writeJson(target, `${directory}/record.json`, {
      formatVersion: PROJECT_STORAGE_FORMAT_VERSION,
      projectId: saved.id,
      savedAt: Date.now(),
      recordHash: recordFingerprint(recordOnTarget),
      ...(guard && { downgradeGuard: guard }),
      record: recordOnTarget,
    });
  }

  // Preserve state for deliberate handoff, outside every executable queue.
  writeJson(target, 'migration-history/project-state.json', {
    lead: saved.lead, earlierLeads: saved.earlierLeads, leadSegment: saved.leadSegment,
    leadDelivery: saved.leadDelivery, dispatch: saved.dispatch, reportFollowUps: saved.reportFollowUps,
    taskStates: saved.tasks.map(({ id, state, workers }) => ({
      id, state, workers: workers.map(({ id, state, appSessionId }) => ({ id, state, appSessionId })),
    })),
    wakes: rebind(saved.wakes, move), inbox: rebind(saved.inbox, move), waiting: rebind(saved.waiting, move),
    hadUnattendedSettings: Boolean(saved.unattended),
  });
  return saved;
}

function copyCanvas(id, requireFile, readEntry, move, owned, sessions) {
  check(identifier.test(id), 'Invalid Canvas ID');
  const owner = `canvases/${id}`;
  const head = readEntry(`${owner}/manifest.json`);
  check(head.canvasId === id && !head.removing && Array.isArray(head.attachedAppSessionIds),
    'Invalid Canvas head');
  check(owned || head.attachedAppSessionIds.some((id) => sessions.has(id)), 'Canvas has no Project owner');
  check(head.attachedAppSessionIds.every((id) => sessions.has(id)), 'Canvas is shared with an unselected chat');
  requireFile(`${owner}/manifest.json`, rebind(head, move));
  for (const revision of head.revisions) {
    check(identifier.test(revision.revisionId), 'Invalid Canvas revision ID');
    const base = `${owner}/revisions/${revision.revisionId}`;
    const metadata = readEntry(`${base}/revision.json`);
    check(metadata.revisionId === revision.revisionId && metadata.designId === revision.designId,
      'Canvas revision identity mismatch');
    requireFile(`${base}/revision.json`, rebind(metadata, move));
    for (const file of metadata.files) {
      const content = requireFile(`${base}/files/${file}`);
      for (const [, digest] of read(content).toString('utf8').matchAll(/canvas-asset:([0-9a-f]{64})\b/g)) {
        const asset = requireFile(`${owner}/assets/${digest}`);
        const meta = readEntry(`${owner}/assets/${digest}.json`);
        check(hashFile(asset) === digest && meta.assetId === digest, 'Canvas asset identity mismatch');
        requireFile(`${owner}/assets/${digest}.json`);
      }
    }
  }
}

function migrateProfile(source, target, spec, move) {
  const files = new Map(Object.entries(spec.files));
  const selectedJson = (name, hash, scan) => frozenJson(within(source, name), hash, scan);
  const readEntry = (name) => selectedJson('profile/' + name, files.get(name));
  const used = new Map();
  function requireFile(name, replacement) {
    if (used.has(name)) return used.get(name);
    const from = within(source, 'profile/' + name);
    const expected = files.get(name);
    const result = within(target, name);
    if (replacement !== undefined) {
      check(digest.test(expected) && hashFile(from) === expected, 'Missing or changed mapped file');
      if (typeof replacement === 'string') write(target, name, replacement);
      else writeJson(target, name, replacement);
    } else copy(from, target, name, expected, textFile.test(name));
    used.set(name, result);
    return result;
  }

  const record = saveProject(source, target, spec, move, selectedJson);
  const sessions = projectChats(record);
  const attachments = migrateHistory(source, target, spec, sessions, record.cwd, move, selectedJson);
  const libraryObjects = new Set();
  const canvasIds = new Set([
    ...record.tasks.map((task) => task.design?.canvasId).filter(Boolean),
    ...migrateLibrary(source, target, spec, sessions, files, move, libraryObjects),
  ]);
  for (const name of libraryObjects) requireFile(name);

  const directory = `projects/${spec.projectId}/`;
  for (const name of files.keys()) {
    if (!name.startsWith(directory) || !projectFile.test(name.slice(directory.length))) continue;
    const text = read(within(source, 'profile/' + name)).toString('utf8');
    checkText(text);
    requireFile(name, documentation(text, move));
  }
  check(!record.tasks.length || used.has(directory + 'PLAN.md'), 'Project with tasks is missing PLAN.md');
  for (const name of ['PLAN.md', 'TEAM.md', 'LEAD.md']) {
    const file = directory + name;
    check(used.has(file) || !exists(within(source, 'profile/' + file)), 'Project document is absent from the inventory');
  }
  for (const id of new Set([...canvasIds, ...(spec.canvases ?? [])])) {
    copyCanvas(id, requireFile, readEntry, move, canvasIds.has(id), sessions);
    const cover = `canvases/${id}/cover.png`;
    if (files.has(cover)) requireFile(cover);
  }
  for (const id of spec.canvasLibrary ?? []) {
    check(identifier.test(id), 'Invalid Canvas Library item ID');
    const folder = `canvas-library/${id}`;
    const value = readEntry(`${folder}/item.json`);
    check(value.item?.itemId === id && (canvasIds.has(value.item.sourceCanvasId) ||
      spec.canvases?.includes(value.item.sourceCanvasId)), 'Canvas Library item has no selected source canvas');
    requireFile(`${folder}/item.json`, rebind(value, move));
    for (const file of value.files) requireFile(`${folder}/files/${file}`);
    for (const { assetId } of value.images) {
      check(digest.test(assetId) && hashFile(requireFile(`${folder}/images/${assetId}`)) === assetId,
        'Canvas Library image identity mismatch');
    }
    if (files.has(`${folder}/thumbnail.png`)) requireFile(`${folder}/thumbnail.png`);
  }

  if (spec.drafts) {
    const drafts = selectedJson('history-export/project-drafts.json', spec.drafts);
    check(drafts.projectId === spec.projectId && Array.isArray(drafts.entries), 'Draft export belongs to another Project');
    const entries = drafts.entries.map(({ appSessionId, text, cwd, attachments: names = [] }) => {
      check((appSessionId == null || sessions.has(appSessionId)) && typeof text === 'string' && Array.isArray(names),
        'Invalid Project draft or unselected chat');
      attachments.push(...names.filter((name) => !attachments.includes(name)));
      return { appSessionId, text, cwd: move(cwd), attachments: names };
    });
    writeJson(target, 'migration-history/drafts.json', { projectId: spec.projectId, entries });
  }

  if (attachments.length) {
    const manifest = selectedJson(STORES.attachments, spec.attachments);
    check(manifest.version === 1, 'Unsupported attachment manifest');
    const objects = Object.create(null);
    for (const name of attachments) {
      check(/^[a-f0-9]{64}\.[a-z0-9]{1,16}$/.test(name), 'Invalid attachment name');
      const file = `chat-attachments/objects/${name}`;
      check(files.get(file) === name.split('.')[0] && manifest.objects[name], 'Missing attachment reference');
      const { mime, createdAt, lastReferencedAt, name: title } = manifest.objects[name];
      // Offline history also references this object, so keep a persistent pin.
      objects[name] = { state: 'sent', refs: 0, pins: 1, mime, createdAt, lastReferencedAt, name: title };
      requireFile(file);
    }
    writeJson(target, 'chat-attachments/attachments.json', { version: 1, objects });
  }

  const appearance = 'window-appearance-preferences.json';
  if (files.has(appearance)) {
    const { version, translucent, backgroundColor } = readEntry(appearance);
    check(version === 1 && typeof translucent === 'boolean' && /^#[0-9a-f]{6}$/i.test(backgroundColor),
      'Invalid window appearance preference');
    requireFile(appearance, { version, translucent, backgroundColor });
  }
  // No scheduler state, Bot data, PR watches, app runtime journal, provider
  // sessions, or saved connections enters the profile. Privacy starts enabled.
  writeJson(target, 'local-privacy-mode.json', { version: 1, enabled: true });
  writeJson(target, 'onboarding.json', { version: 1, completed: true, localAppAutoUpdate: false });
  check(used.size === files.size, 'Inventory contains an unowned or unsupported file');
  return { projectId: record.id, tasks: record.tasks.length, chats: sessions.size, attachments: attachments.length };
}

module.exports = { migrateProfile };
