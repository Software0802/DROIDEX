// stuck.mjs <out> <lead|control>: the input method goes silent (empty composition) at the 5th letter, and hands its letters over only when switched away.
import { open, goTo, spy, look } from './probe-lib.mjs'; import { readFileSync, writeFileSync } from 'node:fs'; import { createRequire } from 'node:module'; import { join } from 'node:path';
const S = JSON.parse(readFileSync(process.env.STATE, 'utf8')); const { chromium } = createRequire(join(S.root, 'package.json'))('@playwright/test');
const [out, where] = process.argv.slice(2); const browser = await chromium.launch();
let page; const lead = where === 'lead';
if (lead) { page = await open({ browser }); await page.waitForTimeout(1200); await goTo(page, 'lead'); if (!(await page.getByRole('button', { name: /stop/i }).count())) { writeFileSync(join(S.home, 'stream'), ''); await page.locator('.cm-content:visible').first().click(); await page.keyboard.insertText('go on'); await page.keyboard.press('Enter'); await page.waitForTimeout(1500); } await page.evaluate(spy); await page.locator('.cm-content:visible').first().click(); }
else { page = await (await browser.newContext({ deviceScaleFactor: 2 })).newPage(); await page.setContent('<input placeholder="Plain page input" style="font:20px system-ui;width:400px;padding:12px;margin:20px">'); await page.locator('input').click(); await page.evaluate(() => { window.__log = []; for (const t of ['compositionstart', 'compositionupdate', 'compositionend', 'input']) document.querySelector('input').addEventListener(t, (e) => __log.push([t, e.data])); }); }
const cdp = await page.context().newCDPSession(page); const rows = [];
const see = async (step) => { await page.waitForTimeout(170); const r = lead ? await page.evaluate(look) : await page.evaluate(() => { const i = document.querySelector('input'); return { doc: i.value, placeholder: i.matches(':placeholder-shown') ? i.placeholder : null }; }); rows.push({ step, ...r }); console.log(where, step.padEnd(34), JSON.stringify({ content: r.doc, placeholder: r.placeholder, composing: r.composing, sel: r.cmSel?.head, sameEditor: r.same, focused: r.focused, color: r.color, opacity: r.opacity, covered: r.covered, height: r.height })); };
const shot = (n) => page.screenshot({ path: join(out, `stuck-${where}-${n}.png`), ...(lead ? { clip: { x: 288, y: 700, width: 1152, height: 200 } } : { clip: { x: 0, y: 0, width: 480, height: 90 } }) });
const press = (c) => cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: c, code: `Key${c.toUpperCase()}`, windowsVirtualKeyCode: 229 });
const set = (t) => cdp.send('Input.imeSetComposition', { text: t, selectionStart: t.length, selectionEnd: t.length });
for (const [c, t] of [['i', 'i'], ['n', 'in'], ['f', 'in f'], ['i', 'in f i']]) { await press(c); await set(t); await see(`${c} -> composition "${t}"`); }
await shot('4-infi');
await press('n'); await set(''); await see('n -> composition ""'); await shot('5-infin');
for (const c of 'ity') { await press(c); await set(''); await see(`${c} -> composition ""`); }
await shot('6-more');
await cdp.send('Input.insertText', { text: 'infinity' }); await see('input method switched: commits'); await shot('7-switched');
writeFileSync(join(out, `stuck-${where}.json`), JSON.stringify({ rows, log: await page.evaluate(() => window.__log) }, null, 1)); process.exit(0);
