// "pending sync" must say why: uploads GitHub refuses (404, 422, 409, 500).
// (Split out of sync-status.test.js; the shared harness is tests/sync-status-common.js.)
const { launch } = require('../lib');
const { failureCase } = require('../sync-status-common');
const results = [];
const check = (n, ok, d='') => results.push(`${ok?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);

(async () => {
  const browser = await launch();

  // ── Every failure explains itself ───────────────────────────────────
  const T = [
    ['404 on write: token cannot see the repo', { PUT: { status: 404, body: { message: 'Not Found' } } }, 'error', 1, /can't find me\/data.*main|can't find me\/data/, /Contents: read & write/],
    ['422 not about the sha: branch missing',   { PUT: { status: 422, body: { message: 'Branch main not found' } } }, 'pending', 1, /Branch main not found/, null],
    ['409 that never clears',                   { PUT: { status: 409, body: { message: 'does not match' } } }, 'pending', 3, /conflict/i, /Retry/],
    ['GitHub 500',                              { PUT: { status: 500, body: { message: 'Server Error' } } }, 'pending', 1, /500.*Server Error/, /Retry/],
  ];
  for (const c of T) await failureCase(browser, check, c);

  console.log(results.join('\n'));
  const f = results.filter(r => r.startsWith('FAIL')).length;
  console.log(`\n${results.length - f}/${results.length} checks passed`);
  await browser.close(); process.exit(f ? 1 : 0);
})().catch(e => { console.log(results.join('\n')); console.error('\nSUITE ERROR:', e.message); process.exit(2); });
