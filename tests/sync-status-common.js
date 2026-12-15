// Shared by the sync-status suites (sync-status, sync-status-write-errors,
// sync-status-auth-network): a fake GitHub with real sha semantics, opening
// the app against it, and reading the sync status and the panel's
// explanation. It was one suite, the slowest at ~45 s; split in three so it
// no longer sets how long a CI shard takes.
const { BASE } = require('./lib');
const b64 = s => Buffer.from(s).toString('base64');
const unb64 = s => Buffer.from(s, 'base64').toString('utf8');
const BOOK = { id: 1750000000000, title: 'Emma', author: 'A', status: 'read', formats: ['physical'] };
const LIB = b64(JSON.stringify([BOOK]));
// This device has already synced with the fake repo's books file (sha r1).
// Cases about uploads start here: from a first sync, the read-and-compare
// could still be running when a case's edit lands, and would hold it.
const SYNCED = { books: [BOOK], ls: { 'booklogger.sha.data/books.json': 'r1' } };

// A GitHub with real sha semantics. `rules` can force a response per method.
function fakeGitHub(initial = {}, rules = {}) {
  const remote = { ...initial }; let n = 0; const log = [];
  const handler = async r => {
    const req = r.request(); const m = req.method();
    const path = decodeURIComponent(new URL(req.url()).pathname.replace(/^\/repos\/[^/]+\/[^/]+\/contents\//, ''));
    const forced = rules[m];
    if (forced && forced.on !== false) {
      log.push(`${m} ${path} -> ${forced.status || 'abort'} (forced)`);
      if (forced.abort) return r.abort('failed');
      return r.fulfill({ status: forced.status, contentType: 'application/json', body: JSON.stringify(forced.body || {}) });
    }
    if (m === 'GET') {
      const f = remote[path]; log.push(`GET ${path} -> ${f ? 200 : 404}`);
      if (!f) return r.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"Not Found"}' });
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sha: f.sha, content: b64(f.text) }) });
    }
    const body = JSON.parse(req.postData()); const f = remote[path];
    if (f && body.sha !== f.sha) {
      log.push(`PUT ${path} -> 422`);
      return r.fulfill({ status: 422, contentType: 'application/json', body: '{"message":"Invalid request. \\"sha\\" wasn\'t supplied."}' });
    }
    const sha = 's' + (++n); remote[path] = { sha, text: unb64(body.content) };
    log.push(`PUT ${path} -> 201`);
    return r.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ content: { sha } }) });
  };
  return { remote, log, handler, rules };
}

async function open(browser, { gh, seed = {} }) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 900 } });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('https://api.github.com/**', gh.handler);
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(s => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    const d = (k, v) => localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
    d('myLibrary', s.books || []); d('mediaLibrary', []); d('bookWishlist', []); d('videoGames', s.games || []);
    d('activeTab', 'books');
    d('booklogger.datarepo', { owner: 'me', repo: 'data', branch: 'main' }); d('booklogger.pat', 'ghp_test');
    for (const [k, v] of Object.entries(s.ls || {})) d(k, v);
  }, seed);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(900);
  // The first sync has to read the repo before a test edits anything: an edit
  // that lands while it is still comparing this device with the repo makes
  // them differ, and the app (rightly) stops to ask how to combine them. On a
  // busy CI runner, 900ms alone was not always enough.
  // Settled = the repo's books file has been read (whatever the status says:
  // several cases here make uploads fail on purpose), plus a moment for the
  // merge that follows the read.
  // A device that already knows the repo's sha and has nothing queued does
  // not read the file at all, so there is nothing to wait for (waiting anyway
  // cost the full 15s on nine of this suite's cases).
  const ls = seed.ls || {};
  const readsRepo = !(ls['booklogger.sha.data/books.json'] && !(ls['booklogger.queue'] || []).length);
  for (let t = 0; readsRepo && t < 150 && !gh.log.some(l => l.startsWith('GET data/books.json')); t++) await page.waitForTimeout(100);
  await page.waitForTimeout(300);
  return { ctx, page, errors };
}
const status = page => page.evaluate(() => { const s = ghStore.syncStatus(); return { status: s.status, err: s.error ? s.error.name + ': ' + s.error.message : null, queue: ghStore.cache.getQueue().length }; });
const problem = page => page.evaluate(() => { openSyncModal(); const b = document.getElementById('ghProblem');
  return { hidden: b.hidden, text: b.textContent, retry: !!document.getElementById('ghRetry'), tip: document.getElementById('syncBadge').title }; });
const edit = page => page.evaluate(() => { books[0].notes = 'x' + Math.random(); save(); });


// Section 1 of the old suite: every failing upload explains itself. Each case
// is [name, forced responses, status it lands in, PUTs tried, why, what to do].
async function failureCase(browser, check, [name, rules, wantStatus, wantPuts, wantWhy, wantFix]) {
  const gh = fakeGitHub({ 'data/books.json': { sha: 'r1', text: JSON.stringify([BOOK]) } }, rules);
  // Already synced with this repo (its sha known here): these cases are
  // about a failing upload, not the first sync, whose read-and-compare
  // could otherwise still be running when the edit lands and hold it.
  const { ctx, page, errors } = await open(browser, { gh, seed: SYNCED });
  gh.log.length = 0;
  await edit(page); await page.waitForTimeout(1500);
  const s = await status(page), p = await problem(page);
  const puts = gh.log.filter(l => l.startsWith('PUT')).length;
  check(`${name}: lands in "${wantStatus}" after ${wantPuts} attempt(s)`, s.status === wantStatus && puts === wantPuts, `${s.status}, ${puts} PUTs, ${s.err}`);
  check(`${name}: the panel says why`, !p.hidden && wantWhy.test(p.text), p.text.slice(0, 140));
  if (wantFix) check(`${name}: and what to do`, wantFix.test(p.text), p.text.slice(-120));
  check(`${name}: Retry is offered, and the badge tooltip carries the reason`, p.retry && p.tip.length > 5, p.tip);
  check(`${name}: not misdiagnosed as an unreadable/oversized file just because the path ends in .json`,
    !/1 MB|valid JSON|couldn't be read/.test(p.text + p.tip), p.tip);
  check(`${name}: no page errors`, errors.length === 0, errors[0] || '');
  await ctx.close();
}

module.exports = { b64, unb64, BOOK, LIB, SYNCED, fakeGitHub, open, status, problem, edit, failureCase };
