import { _electron as electron } from '@playwright/test';
import path from 'node:path';
import { appendFileSync, mkdirSync, mkdtempSync, statfsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
const disk = statfsSync(process.cwd(), { bigint: true });
if (disk.bavail * disk.bsize < 6n * 1024n ** 3n) throw new Error('Less than 6 GiB free');
const root = mkdtempSync(path.join(tmpdir(), 'droidex-t270-ui-'));
const profile = path.join(root, 'profile');
mkdirSync(profile, { recursive: true });
writeFileSync(path.join(profile, 'onboarding.json'), JSON.stringify({ completed: true, version: 1, cliAutoUpdate: false, appAutoUpdate: false }));
const log = (s) => appendFileSync(path.join(root, 'walk.log'), `${new Date().toISOString()} ${s}\n`);
async function step(label, fn, ms = 15000) {
 let timer;
 try { log(`start ${label}`); const result = await Promise.race([fn(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms); })]); log(`end ${label}`); return result; }
 finally { clearTimeout(timer); }
}
let app;
try {
 app = await electron.launch({ args: ['--use-mock-keychain', path.resolve('electron/main.cjs')], cwd: process.cwd(), timeout: 30000, env: { PATH: '/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin', HOME: root, USERPROFILE: root, XDG_CONFIG_HOME: path.join(root, 'config'), DROIDEX_USER_DATA_DIR: profile, DROIDEX_HISTORY_DIR: path.join(root, 'history'), SIDECAR_ENTRY: path.resolve('tools/t270-sidecar.mjs'), CHILD_SESSIONS_SMOKE_LOG: path.join(root, 'sidecar.jsonl'), BRIDGE_PORT: '4115', NODE_BIN: process.execPath, DROIDEX_DISABLE_USAGE_ANALYTICS: '1' } });
 console.log('ISOLATED_PID', app.process().pid); log(`pid ${app.process().pid}`);
 app.process().stdout?.on('data', d => log(`stdout ${String(d)}`));
 app.process().stderr?.on('data', d => log(`stderr ${String(d)}`));
 await step('hide windows', () => app.evaluate(({ app, BrowserWindow }) => {
   app.dock?.hide();
   const hide = (window) => { window.on('show', () => window.hide()); window.hide(); };
   app.on('browser-window-created', (_event, window) => hide(window));
   for (const window of BrowserWindow.getAllWindows()) hide(window);
 }));
 const page = await step('first window', () => app.firstWindow());
 page.on('console', m => log(`console ${m.type()} ${m.text()}`));
 page.on('pageerror', e => log(`pageerror ${e.message}`));
 page.setDefaultTimeout(12000);
 await step('renderer navigation', () => page.waitForURL(url => url.protocol === 'file:' && url.pathname.endsWith('/dist/index.html')));
 await step('renderer loaded', () => page.waitForLoadState('domcontentloaded'));
 await step('bridge ready', () => page.waitForFunction(async () => {
   const bridge = await window.droidex.bridgeInfo();
   return bridge?.port === 4115;
 }));
 await step('initial render', () => page.locator('body').waitFor());
 await step('bridge session list', () => page.locator('[data-testid="session-row"]').first().waitFor({ state: 'attached' }));
 console.log('VISIBLE', (await page.locator('body').innerText()).slice(0, 4000));
 console.log('BUTTONS', JSON.stringify(await page.getByRole('button').evaluateAll(es => es.map(e => ({name:e.getAttribute('aria-label'), title:e.getAttribute('title'), text:e.textContent?.trim()})).filter(x => x.name || x.title || x.text))));
 const input = createInterface({ input: process.stdin });
 for await (const line of input) {
   if (line === 'quit') break;
   try { console.log('RESULT', JSON.stringify(await step('walkthrough step', () => eval(line)))); }
   catch (error) { console.log('ERROR', error.stack); }
 }
} finally {
 if (app) { try { await step('close instance', () => app.close(), 10000); console.log('CLOSE_RETURNED'); } catch (error) { console.log('CLOSE_FAILED', app.process().pid, error.message); process.exitCode = 1; } }
}
