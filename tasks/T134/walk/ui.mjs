import { connect, sleep, SHOTS } from './lib.mjs';
const c = await connect();
const p = c.page;
for (const step of process.argv.slice(2)) {
  const [verb, ...rest] = step.split(':'); const arg = rest.join(':');
  if (verb === 'click') await p.getByRole('button', { name: arg }).first().click();
  if (verb === 'text') await p.getByText(arg, { exact: true }).first().click();
  if (verb === 'mouse') { const [x, y] = arg.split(',').map(Number); await p.mouse.click(x, y); }
  if (verb === 'dbl') { const [x, y] = arg.split(',').map(Number); await p.mouse.dblclick(x, y); }
  if (verb === 'type') await p.keyboard.type(arg);
  if (verb === 'key') await p.keyboard.press(arg);
  if (verb === 'wait') await sleep(Number(arg));
  if (verb === 'exact') await p.getByRole('button', { name: arg, exact: true }).first().click();
  if (verb === 'menu') await p.getByRole('menuitem', { name: arg }).first().click();
  // Never click a menu item that opens a native file panel; set the input instead.
  if (verb === 'upload') await p.locator('input[type=file]').first().setInputFiles(arg);
  if (verb === 'theme') await p.emulateMedia({ colorScheme: arg });
  if (verb === 'label') await p.getByLabel(arg).first().click();
  if (verb === 'body') console.log((await p.locator('body').innerText()).slice(Number(arg || -1500)));
  if (verb === 'shot') await p.screenshot({ path: `${SHOTS}/${arg}.png` });
  if (verb === 'buttons') console.log((await p.locator('button:visible').evaluateAll((b) => b.map((x) => x.getAttribute('aria-label') || x.innerText.trim().replace(/\n/g, ' ')).filter(Boolean))).join(' | '));
}
await c.done();
