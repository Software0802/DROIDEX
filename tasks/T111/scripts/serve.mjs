// serve.mjs <root> <webPort> <sidePort> <stateFile>: one isolated DROIDEX (sidecar + built page), kept running.
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
const [root, WEB, SIDE, stateFile] = process.argv.slice(2);
const lab = dirname(fileURLToPath(import.meta.url));
const WebSocket = createRequire(join(root, 'sidecar/package.json'))('ws');
const home = mkdtempSync(join(lab, '..', 'home-'));
const repo = join(home, 'repo'); mkdirSync(repo);
mkdirSync(join(home, '.codex', 'sessions'), { recursive: true });
const env = { CODEX_PATH: join(lab, 'fake-codex.mjs'), PATH: join(process.execPath, '..') + ':/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, TMPDIR: process.env.TMPDIR, LANG: 'en_US.UTF-8' };
const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { env });
git('init', '-q', '-b', 'main'); writeFileSync(join(repo, 'a.txt'), 'a'); git('add', '.'); git('commit', '-qm', 'a');
const token = randomBytes(32).toString('hex');
const side = spawn(process.execPath, [join(root, 'sidecar/dist/sidecar.mjs')], { cwd: home, env: { ...env, BRIDGE_TOKEN: token, CANVAS_ASSET_SECRET: randomBytes(32).toString('hex'), BRIDGE_PORT: SIDE, DROIDEX_USER_DATA_DIR: join(home, 'data') }, stdio: ['pipe', 'pipe', 'pipe'] });
let log = ''; side.stdout.on('data', (d) => (log += d)); side.stderr.on('data', (d) => (log += d));
const until = async (f, what, ms = 20000) => { const t = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t > ms) throw new Error('timeout ' + what + '\n' + log.slice(-2000)); await new Promise((r) => setTimeout(r, 50)); } };
const web = spawn(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--host', '127.0.0.1', '--port', WEB, '--strictPort'], { cwd: root, stdio: 'ignore' });
const stop = () => { side.kill(); web.kill(); process.exit(); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
try {
  await until(() => /SIDECAR_READY/.test(log), 'sidecar');
  await until(() => fetch(`http://127.0.0.1:${WEB}`).then((r) => r.ok, () => false), 'web');
  const proto = /BRIDGE_PROTOCOL_VERSION\s*=\s*(\d+)/.exec(execFileSync('grep', ['-rhE', 'export const BRIDGE_PROTOCOL_VERSION', join(root, 'packages/protocol/src')], { encoding: 'utf8' }))[1];
  const ws = new WebSocket(`ws://127.0.0.1:${SIDE}?token=${token}&bridgeProtocol=${proto}`);
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  const events = []; ws.on('message', (m) => { const b = JSON.parse(String(m)); for (const e of b.events ?? [{ event: b }]) events.push(e.event); });
  let n = 0; const ask = async (c) => { const requestId = `r${++n}`; ws.send(JSON.stringify({ requestId, ...c })); return until(() => events.find((e) => e.requestId === requestId), c.type); };
  const made = await ask({ type: 'project.create', name: 'Alpha check', goal: 'Say hello', cwd: repo, lead: { provider: 'codex', modelId: 'gpt-6.2-sol' } });
  if (!made.project) throw new Error(JSON.stringify(made));
  ws.send(JSON.stringify({ type: 'session.create', clientRef: 'plain', provider: 'codex', modelId: 'gpt-6.2-sol', cwd: repo, goal: 'Plain chat here', title: 'Plain chat', sessionPurpose: 'chat', autonomy: 'high' }));
  const plain = await until(() => events.find((e) => e.clientRef === 'plain'), 'plain chat');
  writeFileSync(stateFile, JSON.stringify({ root, WEB, SIDE, token, home, project: made.project.id, plain }, null, 1));
  console.log('READY', home, JSON.stringify(plain).slice(0, 400));
} catch (e) { console.error(String(e)); stop(); }
setInterval(() => {}, 1e6);
