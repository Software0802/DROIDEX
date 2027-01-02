// node sheet.mjs <out.png> <columns> <tile width> <images...>: a contact sheet.
import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
const [out, cols, width, ...files] = process.argv.slice(2);
const cell = (f) =>
  `<figure style="margin:0"><figcaption>${path.basename(f)}</figcaption><img width="${width}" src="data:image/png;base64,${readFileSync(f).toString('base64')}"></figure>`;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: Number(cols) * (Number(width) + 8) + 16, height: 600 } });
await page.setContent(`<body style="margin:8px;background:#c0c;color:#fff;font:12px sans-serif;display:grid;gap:8px;grid-template-columns:repeat(${cols},${width}px);align-items:start">${files.map(cell).join('')}</body>`);
await page.screenshot({ path: out, fullPage: true });
await browser.close();
