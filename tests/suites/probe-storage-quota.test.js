// TEMPORARY measurement probe (perf thread), not a regression test: prints
// how many characters this browser's localStorage accepts for one origin,
// for an ASCII-only value and for a value holding one non-Latin-1 character.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
(async () => {
  const browser = await launch();
  const page = await browser.newPage();
  await page.goto(BASE + '/index.html');
  await page.evaluate(() => localStorage.clear());
  const probe = (tail) => page.evaluate((tail) => {
    let lo = 0, hi = 32 * 1024 * 1024;
    while (hi - lo > 4096) {
      const mid = (lo + hi) >> 1;
      try { localStorage.setItem('p', 'x'.repeat(mid) + tail); localStorage.removeItem('p'); lo = mid; } catch { hi = mid; }
    }
    localStorage.removeItem('p'); return lo;
  }, tail);
  const ascii = await probe('');
  const wide = await probe('\u2019');
  const latin1 = await probe('\u00e9');
  console.log(`QUOTA-PROBE ${process.env.BROWSER || 'chromium'} ascii=${ascii} chars, latin1(é)=${latin1} chars, nonLatin1(’)=${wide} chars`);
  // Fails on purpose: tests/run.js prints a suite's output only when it fails.
  check('probe ran (fails on purpose to show the numbers)', false, `ascii ${ascii}, é ${latin1}, ’ ${wide}`);
  await browser.close();
  process.exit(finish() ? 1 : 0);
})().catch(crash);
