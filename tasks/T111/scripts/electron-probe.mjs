// The DROIDEX page inside a hidden Electron window; text arrives through the window's own NSTextInputClient, as from macOS.
import { goTo, spy, look } from './probe-lib.mjs'; import { readFileSync, writeFileSync } from 'node:fs'; import { createRequire } from 'node:module'; import { join } from 'node:path';
const S = JSON.parse(readFileSync(process.env.STATE, 'utf8')); const { chromium } = createRequire(join(S.root, 'package.json'))('@playwright/test'); const WebSocket = createRequire(join(S.root, 'sidecar/package.json'))('ws');
const out = process.argv[2]; const ime = (op, text = '') => fetch('http://127.0.0.1:4106', { method: 'POST', body: JSON.stringify({ op, text }) }).then((r) => r.text());
const browser = await chromium.connectOverCDP('http://127.0.0.1:4105'); const ctx = browser.contexts()[0]; const page = ctx.pages()[0]; page.setDefaultTimeout(10000);
await ctx.addInitScript(() => { localStorage.setItem('droid-theme', JSON.stringify({ mode: 'dark' })); });
await page.routeWebSocket((u) => u.searchParams.has('bridgeProtocol'), (s) => { const u = new URL(s.url()); u.hostname = '127.0.0.1'; u.port = S.SIDE; u.searchParams.set('token', S.token); const w = new WebSocket(u.href); const q = []; w.on('open', () => q.splice(0).forEach((m) => w.send(m))); s.onMessage((m) => (w.readyState === 1 ? w.send(m) : q.push(m))); w.on('message', (m, b) => s.send(b ? m : String(m))); w.on('close', () => s.close().catch(() => {})); w.on('error', () => {}); s.onClose(() => w.close()); });
await page.goto(`http://127.0.0.1:${S.WEB}/`); await page.waitForTimeout(2000); await goTo(page, 'lead');
const cdp = await ctx.newCDPSession(page); await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
console.log(await page.evaluate(() => navigator.userAgent), 'window visible:', await ime('visible'));
const report = {}; const field = page.locator('.cm-content:visible').first();
const RUNS = { 'ordinary infin': ['i', 'in', 'in f', 'in f i', 'in fin', 'in fin i'], 'ordinary infin, unsplit': ['i', 'in', 'inf', 'infi', 'infin', 'infini'], 'nihao': ['n', 'ni', 'ni h', 'ni ha', 'ni hao'], 'goes silent at n': ['i', 'in', 'in f', 'in f i', '', '', ''] };
for (const [name, steps] of Object.entries(RUNS)) {
  await field.click(); await page.keyboard.press('Meta+A'); await page.keyboard.press('Backspace'); await page.evaluate(spy); const rows = []; console.log('##', name);
  const see = async (step) => { await page.waitForTimeout(150); const client = await ime('ask'); const l = await page.evaluate(look); rows.push({ step, client, ...l }); console.log(`${step.padEnd(12)} doc=${JSON.stringify(l.doc)}${l.placeholder ? ' PLACEHOLDER' : ''} composing=${l.composing} same=${l.same} | macOS is told: ${client}`); };
  for (const t of steps) { const r = await ime('mark', t); if (r) console.log(r); await see(JSON.stringify(t)); }
  await ime('insert', 'infin'); await see('insertText');
  report[name] = { rows, log: await page.evaluate(() => window.__log) };
}
writeFileSync(join(out, 'electron-native.json'), JSON.stringify(report, null, 1)); process.exit(0);
