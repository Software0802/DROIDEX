// variants.mjs <state.json> <out>: the same word, but the 5th step reaches the page the less ordinary ways an input method can send it.
import { open, goTo, spy, look } from './probe-lib.mjs'; import { readFileSync, writeFileSync } from 'node:fs'; import { createRequire } from 'node:module'; import { join } from 'node:path';
const S = JSON.parse(readFileSync(process.env.STATE, 'utf8')); const { chromium } = createRequire(join(S.root, 'package.json'))('@playwright/test');
const [out, prefix] = [process.argv[2], process.argv[3] ?? '-']; const P = prefix === '-' ? 0 : prefix.length;
const browser = await chromium.launch(); const page = await open({ browser }); const cdp = await page.context().newCDPSession(page);
await page.waitForTimeout(1200); await goTo(page, 'lead');
const key = (c) => cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: c, code: `Key${c.toUpperCase()}`, windowsVirtualKeyCode: 229 });
const set = (text, extra = {}) => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length, ...extra });
const cases = {
  'plain: in fin': async () => { await set('in fin'); },
  'replaces the whole composition': async () => { await set('in fin', { replacementStart: P, replacementEnd: P + 6 }); },
  'replaces only the last segment': async () => { await set('fin', { replacementStart: P + 3, replacementEnd: P + 6 }); },
  'replacement beyond the text': async () => { await set('in fin', { replacementStart: P, replacementEnd: P + 9 }); },
  'caret at the start of the composition': async () => { await cdp.send('Input.imeSetComposition', { text: 'in fin', selectionStart: 0, selectionEnd: 0 }); },
  'whole composition selected': async () => { await cdp.send('Input.imeSetComposition', { text: 'in fin', selectionStart: 0, selectionEnd: 6 }); },
  'prediction after the caret (in fin|ity)': async () => { await cdp.send('Input.imeSetComposition', { text: 'in finity', selectionStart: 6, selectionEnd: 6 }); },
  'empty composition': async () => { await set(''); },
  'empty, then again': async () => { await set(''); await set('in fin'); },
  'committed, then again': async () => { await cdp.send('Input.insertText', { text: 'infi' }); await set('n'); },
  'composer blurred first': async () => { await page.evaluate(() => document.activeElement.blur()); await set('in fin'); },
};
const report = {};
for (const [name, fifth] of Object.entries(cases)) {
  await page.locator('.cm-content:visible').first().click(); await page.keyboard.press('Meta+A'); await page.keyboard.press('Backspace');
  if (P) await page.keyboard.insertText(prefix);
  await page.evaluate(spy);
  for (const [c, t] of [['i', 'i'], ['n', 'in'], ['f', 'in f'], ['i', 'in f i']]) { await key(c); await set(t); await page.waitForTimeout(70); }
  const rows = {}; const see = async (k) => { await page.waitForTimeout(140); const l = await page.evaluate(look); rows[k] = l; return `${k}: doc=${JSON.stringify(l.doc)} dom=${JSON.stringify(l.dom)}${l.placeholder ? ' PLACEHOLDER' : ''} composing=${l.composing} focused=${l.focused}`; };
  const said = [];
  await key('n'); await fifth().catch((e) => said.push('refused: ' + String(e).split('\n')[0].slice(0, 100))); said.push(await see('n'));
  await page.screenshot({ path: join(out, `variant-${name.replace(/\W+/g, '-')}.png`), clip: { x: 288, y: 780, width: 680, height: 110 } });
  await key('i'); await set('in fin i').catch(() => {}); said.push(await see('next i'));
  await cdp.send('Input.insertText', { text: 'infini' }).catch(() => {}); said.push(await see('commit'));
  report[name] = { rows, log: await page.evaluate(() => window.__log) };
  console.log(`- ${name}\n    ${said.join('\n    ')}`);
}
writeFileSync(join(out, `variants-${P ? 'prefixed' : 'empty'}.json`), JSON.stringify(report, null, 1)); console.log('errors', page.errors); process.exit(0);
