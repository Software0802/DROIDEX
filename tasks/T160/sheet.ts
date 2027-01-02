import { readFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
const S = '/private/tmp/t160-shots/';
const pic = (name: string, label: string) =>
  `<figure><figcaption>${label}</figcaption><div style="width:780px;height:600px;overflow:hidden;border-radius:12px"><img style="margin-left:-500px" src="data:image/png;base64,${readFileSync(S + name + '.png').toString('base64')}"></div></figure>`;
const sheets: Record<string, string[]> = {
  '改前改后': [pic('before-dark-hover', '改前 · 深色'), pic('after-dark-hover', '改后 · 深色'), pic('before-light-hover', '改前 · 浅色'), pic('after-light-hover', '改后 · 浅色')],
  '各种状态': [pic('after-dark-long', '30 步长清单 · 停在当前步骤'), pic('after-light-long', '30 步长清单 · 浅色'), pic('after-dark-paused', '已暂停 · 有清单'), pic('after-light-paused-none', '已暂停 · 没有清单'), pic('after-dark-none', '没有清单'), pic('after-light-keyboard', '键盘选中')],
};
const browser = await chromium.launch();
for (const [name, pics] of Object.entries(sheets)) {
  const page = await browser.newPage({ viewport: { width: 1640, height: 800 } });
  await page.setContent(`<style>body{margin:0;padding:24px;background:#777;font:600 20px "PingFang SC"}main{display:grid;grid-template-columns:repeat(2,780px);gap:24px}figure{margin:0}figcaption{color:#fff;padding-bottom:8px}</style><main>${pics.join('')}</main>`);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `tasks/T160/shots/${name}.png`, fullPage: true });
}
await browser.close();
