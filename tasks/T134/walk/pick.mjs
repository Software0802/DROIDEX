// Picks a file through the app's (faked) system panel, sends it, and prints what reached the agent.
// pick.mjs <file> <text> <shot name> <add button> <menu item>
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { connect, sleep, requests, SHOTS, S } from './lib.mjs';
const [file, text, shot, add, item] = process.argv.slice(2);
writeFileSync(
  join(S.home, 'dialogs.json'),
  JSON.stringify({ showOpenDialog: { canceled: false, filePaths: [file] }, showMessageBox: { response: 1 } }),
);
const c = await connect();
const p = c.page;
const seen = requests().length;
await p.getByRole('button', { name: add }).last().click();
await sleep(600);
await p.getByText(item, { exact: true }).first().click();
await sleep(3000);
await p.screenshot({ path: `${SHOTS}/${shot}-attached.png` });
const box = p.locator('[contenteditable=true], textarea').last();
await box.click();
await p.keyboard.type(text);
await p.keyboard.press('Enter');
await sleep(6000);
await p.screenshot({ path: `${SHOTS}/${shot}-sent.png` });
for (const r of requests().slice(seen).filter((r) => r.method === 'turn/start' || r.method === 'turn/steer')) {
  console.log(
    r.method,
    r.params.input.map((i) => (i.type === 'text' ? `text:${i.text.slice(-120)}` : `${i.type}:${(i.path ?? i.url ?? '').slice(0, 160)}`)),
  );
}
console.log((await p.locator('body').innerText()).slice(-350));
await c.done();
