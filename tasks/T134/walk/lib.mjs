// Drives one running test copy. HOME_DIR and PORT name it; REPO is the worktree.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
export const S = { repo: fileURLToPath(new URL('../../..', import.meta.url)), home: process.env.HOME_DIR, cdp: Number(process.env.PORT) };
export const SHOTS = '/private/tmp/t134-walk/shots';
const req = createRequire(join(S.repo, 'package.json'));
const { chromium } = req('@playwright/test');
const WebSocket = createRequire(join(S.repo, 'sidecar/package.json'))('ws');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(test, label, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) { const v = await test(); if (v) return v; if (Date.now() > end) throw new Error('timeout: ' + label); await sleep(100); }
}
export async function connect() {
  const browser = await until(() => chromium.connectOverCDP(`http://127.0.0.1:${S.cdp}`).catch(() => null), 'cdp', 30000);
  const ctx = browser.contexts()[0];
  const page = await until(() => ctx.pages().find((p) => p.url().includes('index.html')), 'page');
  page.setDefaultTimeout(15000);
  await until(() => page.evaluate(() => !!window.droidex), 'preload');
  const { port, token } = await page.evaluate(() => window.droidex.bridgeInfo());
  const pick = (name) => Number(new RegExp(name + String.raw`\s*=\s*(\d+)`).exec(execFileSync('grep', ['-rhE', `const ${name} =`, join(S.repo, 'packages/protocol/src')], { encoding: 'utf8' }))[1]);
  const BRIDGE_PROTOCOL_VERSION = pick('BRIDGE_PROTOCOL_VERSION'), PROJECT_PROTOCOL_VERSION = pick('PROJECT_PROTOCOL_VERSION');
  const ws = new WebSocket(`ws://127.0.0.1:${port}?token=${token}&bridgeProtocol=${BRIDGE_PROTOCOL_VERSION}`);
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  const events = [];
  ws.on('message', (m) => { const b = JSON.parse(String(m)); for (const e of b.events ?? [{ event: b }]) events.push(e.event); });
  let n = 0;
  const ask = async (command) => {
    const requestId = `lab-${process.pid}-${++n}`;
    ws.send(JSON.stringify({ requestId, clientProtocolVersion: PROJECT_PROTOCOL_VERSION, ...command }));
    return until(() => events.find((e) => e.requestId === requestId), command.type);
  };
  return { browser, ctx, page, ws, events, ask, done: async () => { ws.close(); await browser.close(); } };
}
export const requests = () => { const f = join(S.home, 'codex-requests.jsonl'); return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []; };
export const threads = () => requests().filter((r) => r.threadStarted).map((r) => ({ id: r.threadStarted, params: r.params, turns: requests().filter((t) => t.turn === r.threadStarted).map((t) => t.text) }));
export const release = (id) => writeFileSync(join(S.home, 'release-' + id), '');
let seq = 0;
export async function call(threadId, namespace, tool, args = {}, ms = 60000) {
  const name = `${Date.now()}-${process.pid}-${++seq}`;
  const dir = join(S.home, 'calls'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name + '.tmp'), JSON.stringify({ threadId, namespace, tool, args }));
  renameSync(join(dir, name + '.tmp'), join(dir, name + '.call'));
  const out = join(dir, name + '.result');
  await until(() => existsSync(out), `${tool} reply`, ms);
  await sleep(50);
  const reply = JSON.parse(readFileSync(out, 'utf8'));
  return { ok: reply.success, text: (reply.contentItems ?? []).map((i) => i.text ?? '[image ' + (i.imageUrl?.length ?? 0) + ']').join('\n'), images: (reply.contentItems ?? []).filter((i) => i.imageUrl).map((i) => i.imageUrl) };
}
