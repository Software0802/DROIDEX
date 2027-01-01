// Pastes an image into the visible composer, sends it, and prints what reached the agent.
// paste.mjs <file> <text> <shot name>
import { readFileSync } from 'node:fs';
import { connect, sleep, requests, SHOTS } from './lib.mjs';
const [file, text, shot] = process.argv.slice(2);
const c = await connect();
const p = c.page;
const seen = requests().length;
const box = p.locator('[contenteditable=true], textarea').last();
await box.click();
await p.evaluate(async (b64) => {
  const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
  const data = new DataTransfer();
  data.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }));
  document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
}, readFileSync(file).toString('base64'));
await sleep(3000);
await p.screenshot({ path: `${SHOTS}/${shot}-attached.png` });
await box.click();
await p.keyboard.type(text);
await p.keyboard.press('Enter');
await sleep(6000);
await p.screenshot({ path: `${SHOTS}/${shot}-sent.png` });
for (const r of requests().slice(seen).filter((r) => r.method === 'turn/start' || r.method === 'turn/steer')) {
  console.log(
    r.method,
    r.params.input.map((i) => (i.type === 'text' ? `text:${i.text.slice(-120)}` : `${i.type}:${(i.path ?? i.url ?? '').slice(0, 120)}`)),
  );
}
await c.done();
