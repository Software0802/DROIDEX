const { open } = require('./common.cjs');
(async () => {
  const [port] = process.argv.slice(2);
  const { browser, page } = await open(port);
  const keys = await page.evaluate(() => {
    const found = Object.keys(localStorage).filter((k) => /draft/i.test(k));
    found.forEach((k) => localStorage.removeItem(k));
    return found;
  });
  console.log('removed keys', JSON.stringify(keys));
  await page.reload();
  await page.waitForTimeout(2500);
  await browser.close();
})().catch((e) => { console.error('ERR', e.message.slice(0, 300)); process.exit(1); });
