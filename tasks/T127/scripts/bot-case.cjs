const fs = require('node:fs');
const path = require('node:path');
const { open } = require('./common.cjs');
// Usage: bot-case.cjs <port> <out> <home> <label> <file> <pick|paste>
(async () => {
  const [port, out, home, label, file, mode] = process.argv.slice(2);
  const { browser, page } = await open(port);
  const logPath = `${home}/app.log`;
  const logBefore = fs.readFileSync(logPath, 'utf8').length;
  const agentBefore = fs.existsSync(`${home}/fake-agent-received.jsonl`) ? fs.readFileSync(`${home}/fake-agent-received.jsonl`, 'utf8').split('\n').length : 0;
  for (const n of ['Skip setup', 'Not now']) {
    const b = page.getByRole('button', { name: n });
    if (await b.count()) await b.first().click().catch(() => {});
    await page.waitForTimeout(500);
  }
  // The Bots entry may already be open; the Bot composer shows its placeholder.
  if (!(await page.getByPlaceholder('Message Bot').count())) {
    await page.getByRole('button', { name: /^Bots/ }).first().click();
  }
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${out}/${label}-bots.png` });
  // The Bot composer's plus button has no accessible name; its position is stable at 1440x900.
  const addBtn = { count: async () => 1, first: () => ({ click: () => page.mouse.click(715, 837) }) };
  if (mode === 'pick') {
    fs.writeFileSync(path.join(home, 'dialogs.json'), JSON.stringify({ showOpenDialog: { canceled: false, filePaths: [file] } }));
    await addBtn.first().click();
    await page.waitForTimeout(600);
    await page.getByRole('menuitem', { name: /Photos and files/ }).first().click().catch(() => page.getByText('Photos and files').first().click());
  } else {
    const b64 = fs.readFileSync(file).toString('base64');
    await page.locator('[contenteditable=true], textarea').last().click();
    await page.evaluate(async ({ b64, name }) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const dt = new DataTransfer(); dt.items.add(new File([bytes], name, { type: 'image/png' }));
      document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, { b64, name: path.basename(file) });
  }
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${out}/${label}-attached.png` });
  const field = page.locator('[contenteditable=true], textarea').last();
  await field.click();
  await page.keyboard.type(` ${label} check`);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(4000);
  await page.screenshot({ path: `${out}/${label}-sent.png` });
  const toasts = await page.$$eval('[role=alert], [role=status], [data-sonner-toast], [class*=toast]', (els) => els.map((e) => e.textContent.trim().slice(0, 200)).filter(Boolean));
  console.log('toasts', JSON.stringify([...new Set(toasts)].slice(0, 6)));
  console.log('field after send', JSON.stringify((await field.textContent().catch(() => '')).slice(0, 120)));
  const newLog = fs.readFileSync(logPath, 'utf8').slice(logBefore);
  console.log('log:', newLog.split('\n').filter((l) => /Error|Refus/.test(l)).map((l) => l.slice(0, 200)).slice(0, 4).join('\n'));
  const agentAfter = fs.existsSync(`${home}/fake-agent-received.jsonl`) ? fs.readFileSync(`${home}/fake-agent-received.jsonl`, 'utf8').split('\n').length : 0;
  console.log('agent new lines', agentAfter - agentBefore);
  await browser.close();
})().catch((e) => { console.error('ERR', e.message.slice(0, 300)); process.exit(1); });
