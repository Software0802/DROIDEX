import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';
const img = (n: string) => `data:image/png;base64,${readFileSync(`tasks/T146/shots/${n}.png`).toString('base64')}`;
const CASES = [['none', '没有限制'], ['restricted', '有限制'], ['confirm', '限制待确认'], ['failed', '限制保存失败']];
const browser = await chromium.launch({ headless: true });
await Promise.all((['desktop', 'phone'] as const).map(async (size) => {
  const w = size === 'desktop' ? 480 : 390, h = size === 'desktop' ? 620 : 720, x = size === 'desktop' ? 960 : 0;
  const cell = (n: string) => `<div style="width:${w}px;height:${h}px;border-radius:8px;background:url(${img(n)}) -${x}px 0 no-repeat"></div>`;
  const rows = CASES.map(([id, name]) => `<h2>${name}</h2><div class=r>${['light', 'dark'].flatMap((t) => ['before', 'after'].map((l) => `<figure><figcaption>${l === 'before' ? '改前' : '改后'} · ${t === 'light' ? '浅色' : '深色'}</figcaption>${cell(`${l}-${id}-${size}-${t}`)}</figure>`)).join('')}</div>`).join('');
  const page = await browser.newPage({ viewport: { width: 4 * (w + 20) + 20, height: 800 } });
  await page.setContent(`<style>body{margin:0;padding:20px;background:#888;font:15px system-ui}h2{margin:16px 0 8px;font-size:20px}.r{display:flex;gap:20px}figure{margin:0}figcaption{margin-bottom:6px}</style>${rows}`);
  await page.screenshot({ path: `tasks/T146/tasks-page-${size}.png`, fullPage: true });
}));
await browser.close();
