// What the input method is told its own composition says, field by field.
import { goTo } from './probe-lib.mjs'; import { readFileSync, writeFileSync } from 'node:fs'; import { createRequire } from 'node:module'; import { join } from 'node:path';
const S = JSON.parse(readFileSync(process.env.STATE, 'utf8')); const { chromium } = createRequire(join(S.root, 'package.json'))('@playwright/test'); const WebSocket = createRequire(join(S.root, 'sidecar/package.json'))('ws');
const ime = (op, text = '') => fetch('http://127.0.0.1:4106', { method: 'POST', body: JSON.stringify({ op, text }) }).then((r) => r.text());
const browser = await chromium.connectOverCDP('http://127.0.0.1:4105'); const ctx = browser.contexts()[0]; const page = ctx.pages()[0]; page.setDefaultTimeout(8000);
const cdp = await ctx.newCDPSession(page); await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }); const all = {};
const ask = async (name, prefix, before) => {
  const field = page.locator('.cm-content:visible, [data-plain]').first(); await field.click(); await page.keyboard.press('Meta+A'); await page.keyboard.press('Backspace'); await page.waitForTimeout(150);
  if (prefix) await page.keyboard.insertText(prefix); if (before) await page.evaluate(before); await page.waitForTimeout(250);
  const said = []; for (const t of ['i', 'in', 'in f', 'in f i', 'in fin']) { await ime('mark', t); await page.waitForTimeout(110); const a = await ime('ask'); said.push([t, /marked=(.*?) selected/.exec(a)?.[1], /substring=(.*) rect/s.exec(a)?.[1]]); }
  await ime('insert', 'infin'); await page.waitForTimeout(80); all[name] = said; console.log(name.padEnd(46), said.map(([t, m, s]) => `${t}→${JSON.stringify(s)}`).join('  '));
};
await page.unrouteAll(); 
await page.goto('about:blank');
await page.setContent('<input data-plain placeholder="Message the lead">'); await ask('plain <input> with placeholder', '');
await page.setContent('<textarea data-plain placeholder="Message the lead"></textarea>'); await ask('plain <textarea> with placeholder', '');
await page.setContent('<div data-plain contenteditable style="width:300px;min-height:20px"></div>'); await ask('plain contenteditable, no placeholder', '');
await page.routeWebSocket((u) => u.searchParams.has('bridgeProtocol'), (s) => { const u = new URL(s.url()); u.hostname = '127.0.0.1'; u.port = S.SIDE; u.searchParams.set('token', S.token); const w = new WebSocket(u.href); const q = []; w.on('open', () => q.splice(0).forEach((m) => w.send(m))); s.onMessage((m) => (w.readyState === 1 ? w.send(m) : q.push(m))); w.on('message', (m, b) => s.send(b ? m : String(m))); w.on('close', () => s.close().catch(() => {})); w.on('error', () => {}); s.onClose(() => w.close()); });
await page.goto(`http://127.0.0.1:${S.WEB}/`); await page.waitForTimeout(1800); await goTo(page, 'lead');
await ask('DROIDEX lead chat, empty', ''); await ask('DROIDEX lead chat, "ab " already there', 'ab ');
await ask('DROIDEX lead chat, empty, placeholder in CSS', '', () => { const c = [...document.querySelectorAll('.cm-content')].find((e) => e.offsetParent); const p = c.querySelector('.cm-placeholder'); document.head.insertAdjacentHTML('beforeend', '<style>.cm-placeholder::before{content:attr(data-t)}</style>'); c.cmTile.root.view.observer.ignore(() => { p.dataset.t = p.textContent; p.textContent = ''; }); const at = getSelection(); at.collapse(c.querySelector('.cm-line'), 0); });
await goTo(page, 'bot'); await ask('DROIDEX Bot chat, empty', '');
writeFileSync(process.argv[2], JSON.stringify(all, null, 1)); process.exit(0);
