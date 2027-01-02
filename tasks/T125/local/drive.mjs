// node drive.mjs <script.mjs>: runs a step against the hidden instance.
import { chromium } from '@playwright/test';
import path from 'node:path';
const browser = await chromium.connectOverCDP('http://127.0.0.1:4130');
const page = browser.contexts()[0].pages().find((p) => p.url().includes('index.html'));
page.setDefaultTimeout(15_000);
const root = (await import('node:fs')).readFileSync('/tmp/t125-root', 'utf8').trim();
const click = (role, name) => page.getByRole(role, { name, exact: true }).click();
const shot = (name) => page.screenshot({ path: path.join(root, `${name}.png`), timeout: 10_000 });
const step = await import(path.resolve(process.argv[2]));
try {
  await step.default({ page, click, shot, root, browser });
} catch (error) {
  console.log(String(error).slice(0, 1500));
}
await browser.close();
