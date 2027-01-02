// Shared by the other scripts; STATE names the file serve.mjs wrote.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const S = JSON.parse(readFileSync(process.env.STATE, 'utf8'));
const WebSocket = createRequire(join(S.root, 'sidecar/package.json'))('ws');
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
