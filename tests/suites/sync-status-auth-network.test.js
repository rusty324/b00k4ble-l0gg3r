// "pending sync" must say why: rate limit, bad token, and no network.
// (Split out of sync-status.test.js; the shared harness is tests/sync-status-common.js.)
const { launch } = require('../lib');
const { failureCase } = require('../sync-status-common');
const results = [];
const check = (n, ok, d='') => results.push(`${ok?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);

(async () => {
  const browser = await launch();

  // ── Every failure explains itself ───────────────────────────────────
  const T = [
    ['403 rate limit',                          { PUT: { status: 403, body: { message: 'API rate limit exceeded' } } }, 'error', 1, /rate limit exceeded/, /throttling requests, not a bad token/],
    ['401 bad credentials',                     { PUT: { status: 401, body: { message: 'Bad credentials' } } }, 'error', 1, /Bad credentials/, /fresh one/],
    ['network failure',                         { PUT: { abort: true } }, 'pending', 1, /didn't go through|offline/, /retries every 30 seconds/],
  ];
  for (const c of T) await failureCase(browser, check, c);

  console.log(results.join('\n'));
  const f = results.filter(r => r.startsWith('FAIL')).length;
  console.log(`\n${results.length - f}/${results.length} checks passed`);
  await browser.close(); process.exit(f ? 1 : 0);
})().catch(e => { console.log(results.join('\n')); console.error('\nSUITE ERROR:', e.message); process.exit(2); });
