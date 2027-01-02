// probe.mjs <state.json> <outDir> <where:lead|plain|bot> <live:0|1> <prefix> <word=step,step,…> [more words…]
// Types a word the way an input method does: a 229 key press, then the composition text, letter by letter.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
const [stateFile, out, where, live, prefix, ...words] = process.argv.slice(2);
const S = JSON.parse(readFileSync(stateFile, 'utf8'));
const { chromium } = createRequire(join(S.root, 'package.json'))('@playwright/test');
const WebSocket = createRequire(join(S.root, 'sidecar/package.json'))('ws');
mkdirSync(out, { recursive: true });
export async function open({ browser }) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', deviceScaleFactor: 2 });
  await ctx.addInitScript(() => { localStorage.setItem('droid-theme', JSON.stringify({ mode: 'dark' })); localStorage.setItem('droid-draft-provider', 'codex'); });
  const page = await ctx.newPage(); page.setDefaultTimeout(10000);
  page.errors = []; page.on('pageerror', (e) => page.errors.push(String(e)));
  await page.routeWebSocket((u) => u.searchParams.has('bridgeProtocol'), (s) => {
    const u = new URL(s.url()); u.hostname = '127.0.0.1'; u.port = S.SIDE; u.searchParams.set('token', S.token);
    const w = new WebSocket(u.href); const q = [];
    w.on('open', () => q.splice(0).forEach((m) => w.send(m)));
    s.onMessage((m) => (w.readyState === 1 ? w.send(m) : q.push(m)));
    w.on('message', (m, bin) => s.send(bin ? m : String(m)));
    w.on('close', () => s.close().catch(() => {})); w.on('error', () => {}); s.onClose(() => w.close());
  });
  await page.goto(`http://127.0.0.1:${S.WEB}/`);
  await page.addStyleTag({ content: '.toast-stack{display:none!important}' });
  return page;
}
export const spy = () => {
  const content = [...document.querySelectorAll('.cm-content')].find((el) => el.offsetParent);
  const view = content.cmTile.root.view; const log = (window.__log = []);
  content.__mark = content.closest('.cm-editor').__mark = Math.random(); window.__mark = content.__mark; window.__view = view;
  const at = () => Math.round(performance.now());
  for (const t of ['compositionstart', 'compositionupdate', 'compositionend', 'beforeinput', 'input', 'blur', 'focus', 'keydown'])
    content.addEventListener(t, (e) => log.push({ at: at(), ev: t, data: e.data ?? e.key, type: e.inputType, isComposing: e.isComposing, prevented: e.defaultPrevented }), true);
  const update = view.update;
  view.update = function (trs) { for (const tr of trs) log.push({ at: at(), tr: tr.annotations?.map((a) => a.value).filter((v) => typeof v === 'string').join() || 'app', changes: tr.docChanged ? JSON.stringify(tr.changes) : undefined, sel: tr.selection ? tr.selection.main.head : undefined, effects: tr.effects.length || undefined, composing: view.inputState.composing, stack: tr.annotations?.some((a) => a.value === 'input.type') ? undefined : new Error().stack.split('\n').slice(2, 7).map((l) => l.trim().replace(/https?:\/\/[^/]+/, '')).join(' < ') }); return update.call(this, trs); };
  let renders = 0; new MutationObserver((l) => (renders += l.length)).observe(content, { childList: true, subtree: true, characterData: true }); window.__mutations = () => { const n = renders; renders = 0; return n; };
};
export const look = () => {
  const editor = [...document.querySelectorAll('.cm-editor')].find((el) => el.offsetParent); const c = editor?.querySelector('.cm-content');
  if (!c) return { editor: 'gone' };
  const view = c.cmTile.root.view; const line = c.querySelector('.cm-line'); const s = getComputedStyle(line); const sel = getSelection();
  let opacity = 1; for (let n = line; n; n = n.parentElement) opacity *= +getComputedStyle(n).opacity;
  const r = line.getBoundingClientRect(); const top = document.elementFromPoint(r.left + 5, r.top + r.height / 2);
  return { same: c.__mark === window.__mark, doc: view.state.doc.toString(), dom: line.textContent, placeholder: c.querySelector('.cm-placeholder')?.textContent ?? null, composing: view.inputState.composing, cmSel: view.state.selection.main.toJSON(), domSel: [sel.anchorNode?.nodeName, sel.anchorOffset, sel.focusOffset], focused: document.activeElement === c, color: s.color, opacity, covered: !(top && c.contains(top)), height: Math.round(editor.getBoundingClientRect().height), scroll: view.scrollDOM.scrollTop, mutations: window.__mutations?.(), stop: [...document.querySelectorAll('button')].some((b) => /stop/i.test(b.ariaLabel ?? '') && b.offsetParent), chatChars: (document.querySelector('main') ?? document.body).innerText.length, draft: Object.values(JSON.parse(localStorage.getItem('droid-composer-drafts') ?? '{}').drafts ?? {}).map((d) => d.text).join('|'), html: line.innerHTML.slice(0, 200) };
};
export async function goTo(page, where) {
  if (where === 'lead') await page.getByTestId('sidebar-project').filter({ hasText: 'Alpha check' }).click();
  else if (where === 'bot') { await page.getByRole('button', { name: /^Bots?(,|$)/ }).first().click(); const skip = page.getByRole('button', { name: 'Skip setup' }); await skip.click({ timeout: 2500 }).catch(() => {}); await page.waitForTimeout(1500);  }
  else if (where === 'plain') { await page.locator('.cm-content:visible').first().click(); await page.keyboard.insertText('Plain chat here'); await page.keyboard.press('Enter'); await page.waitForTimeout(2500); }
  await page.locator('.cm-content:visible').first().waitFor();
  await page.waitForTimeout(700);
}
const KEY = (c) => ({ key: c, code: `Key${c.toUpperCase()}`, windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 0 });
if (process.argv[1].endsWith('probe.mjs')) {
  const browser = await chromium.launch(); const report = [];
  try {
    const page = await open({ browser }); const cdp = await page.context().newCDPSession(page);
    await page.waitForTimeout(1200); await goTo(page, where);
    if (live === '1') {
      writeFileSync(join(S.home, 'stream'), '');
      await page.locator('.cm-content:visible').first().click(); await page.keyboard.insertText('go on'); await page.keyboard.press('Enter');
      await page.waitForTimeout(1500);
      console.log('turn running:', await page.getByRole('button', { name: /stop/i }).count() > 0);
    }
    for (const spec of words) {
      const [word, seq] = spec.split('='); const steps = seq ? seq.split(',') : [...word].map((_, i) => word.slice(0, i + 1));
      await page.locator('.cm-content:visible').first().click(); await page.keyboard.press('Meta+A'); await page.keyboard.press('Backspace');
      if (prefix !== '-') await page.keyboard.insertText(prefix);
      await page.evaluate(spy);
      const rows = [];
      for (const [i, text] of steps.entries()) {
        const k = KEY(word[i] ?? 'a');
        await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...k });
        await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
        await page.waitForTimeout(320);
        const row = { step: text, ...(await page.evaluate(look)) }; rows.push(row);
        await page.screenshot({ path: join(out, `${where}-${live === '1' ? 'live' : 'idle'}-${prefix === '-' ? 'empty' : 'prefixed'}-${word}-${i + 1}.png`), clip: { x: 288, y: 780, width: 680, height: 110 } });
      }
      await cdp.send('Input.insertText', { text: word }); await page.waitForTimeout(120);
      rows.push({ step: `commit ${word}`, ...(await page.evaluate(look)) });
      const log = await page.evaluate(() => window.__log);
      report.push({ where, live, prefix, word, rows, log });
      const want = (prefix === '-' ? '' : prefix);
      console.log('  stop button', rows.map((r) => +r.stop).join(''), 'chat characters', rows.map((r) => r.chatChars).join(' '), 'saved draft', JSON.stringify(rows.map((r) => r.draft))); console.log(`${where} live=${live} prefix=${prefix} ${word}:`, rows.map((r) => `${r.doc === want + (r.step.startsWith('commit ') ? word : r.step) && r.same && !r.placeholder && !r.covered && r.opacity === 1 ? 'ok' : 'BAD'}[${r.doc}]${r.composing}`).join(' '), '| foreign transactions while composing:', log.filter((l) => l.tr && l.composing >= 0 && !/^input/.test(l.tr)).map((l) => `${l.tr}${l.changes ? ' CHANGES ' + l.changes : ''}${l.sel !== undefined ? ' sel' : ''}`).join('; ') || 'none');
    }
    console.log('page errors', page.errors.length, page.errors.slice(0, 3));
  } finally { await browser.close(); }
  writeFileSync(join(out, `${where}-${live}-${prefix === '-' ? 'empty' : 'prefixed'}.json`), JSON.stringify(report, null, 1));
}
if (process.argv[1].endsWith('probe.mjs')) process.exit(0);
