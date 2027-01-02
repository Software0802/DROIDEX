import { end } from './lab.ts';
import { open } from './ui.ts';
const u = await open('KEY-ui', 'codex');
await u.page.waitForTimeout(6000);
await u.shot('look-1');
console.log(await u.page.evaluate(() => document.body.innerText.slice(0, 1500)));
console.log((await u.page.locator('button:visible').evaluateAll((b: any[]) => b.map((x) => x.getAttribute('aria-label') || x.innerText.trim().replace(/\n/g, ' ')).filter(Boolean))).join(' | '));
await u.close();
await end(0);
