import { chromium } from '@playwright/test';
import { measureUi } from '../../tests/perf/project/ui';
const browser = await chromium.launch();
for (const [name, port] of [['base', 4150], ['mine', 4152], ['base', 4150], ['mine', 4152]] as const) {
  const ui = await measureUi(browser, `http://127.0.0.1:${String(port)}/`);
  console.log(name, 'long tasks', ui.longTasks, 'switch p95', Math.round(ui.switchP95Ms), 'first open', Math.round(ui.firstOpenMs), 'other rows', ui.otherRowsChanged, 'nodes', ui.nodes);
}
await browser.close();
