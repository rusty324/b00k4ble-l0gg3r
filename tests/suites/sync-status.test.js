// "pending sync" must say why, and the known permanent stalls must be gone.
// The failing-upload explanations are in sync-status-write-errors and
// sync-status-auth-network; the shared harness is tests/sync-status-common.js.
const { launch } = require('../lib');
const { BOOK, SYNCED, fakeGitHub, open, status, problem, edit } = require('../sync-status-common');
const results = [];
const check = (n, ok, d='') => results.push(`${ok?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);

(async () => {
  const browser = await launch();

  // ── 2. Healthy: no noise ────────────────────────────────────────────
  { const gh = fakeGitHub({ 'data/books.json': { sha: 'r1', text: JSON.stringify([BOOK]) } });
    const { ctx, page } = await open(browser, { gh, seed: SYNCED });
    await edit(page); await page.waitForTimeout(1200);
    const s = await status(page), p = await problem(page);
    check('healthy: synced, queue empty, explanation hidden, no tooltip', s.status === 'ok' && s.queue === 0 && p.hidden && p.tip === '', JSON.stringify([s, p.hidden, p.tip]));
    await ctx.close(); }

  // ── 3. Retry actually recovers ──────────────────────────────────────
  { const gh = fakeGitHub({ 'data/books.json': { sha: 'r1', text: JSON.stringify([BOOK]) } }, { PUT: { status: 500, body: { message: 'Server Error' } } });
    const { ctx, page } = await open(browser, { gh, seed: SYNCED });
    await edit(page); await page.waitForTimeout(1200);
    check('retry: stuck while GitHub is failing', (await status(page)).status === 'pending');
    gh.rules.PUT.on = false;                                   // GitHub recovers
    await page.evaluate(() => openSyncModal()); await page.click('#ghRetry'); await page.waitForTimeout(1200);
    const s = await status(page), p = await problem(page);
    check('retry: one tap drains the queue and clears the explanation', s.status === 'ok' && s.queue === 0 && p.hidden, JSON.stringify([s, p.hidden]));
    check('retry: the edit reached the remote', gh.remote['data/books.json'].text.includes('"notes"'));
    await ctx.close(); }

  // ── 4. The permanent stall: a dirty path, and `null` in the repo ────
  const GAME = { id: 1750000000000, title: 'Hades', status: 'playing', platforms: [{ platform: 'steam', formats: [] }] };
  const dirtySeed = { games: [GAME], ls: { 'booklogger.data.data/games.json': [GAME], 'booklogger.queue': ['data/games.json'] } };
  { const gh = fakeGitHub({ 'data/games.json': { sha: 'null-sha', text: 'null\n' } });
    const { ctx, page, errors } = await open(browser, { gh, seed: dirtySeed });
    await page.waitForTimeout(2500);
    const s = await status(page);
    check('null in repo + dirty local: the queue drains without waiting 30s', s.status === 'ok' && s.queue === 0, JSON.stringify(s));
    check('and the repo now holds the real list', JSON.parse(gh.remote['data/games.json'].text).some(g => g.title === 'Hades'), gh.remote['data/games.json'].text.slice(0, 50));
    check('and no "not iterable" error anywhere', errors.length === 0 && !/iterable/.test(s.err || ''), errors[0] || s.err || '');
    await ctx.close(); }

  { const gh = fakeGitHub({ 'data/games.json': { sha: 'null-sha', text: 'null\n' } });
    const { ctx, page } = await open(browser, { gh, seed: { games: [GAME] } });   // NOT dirty
    await page.waitForTimeout(2500);
    check('null in repo, local games present: the local game is NOT wiped', await page.evaluate(() => videoGames.length) === 1);
    check('and it is uploaded over the null', JSON.parse(gh.remote['data/games.json'].text).length === 1, gh.remote['data/games.json'].text.slice(0, 50));
    await ctx.close(); }

  // ── 5. Never write null again ───────────────────────────────────────
  { const gh = fakeGitHub();
    const { ctx, page } = await open(browser, { gh });                       // everything empty
    await page.evaluate(() => ghStore.pushAllData()); await page.waitForTimeout(1500);
    const texts = Object.fromEntries(Object.entries(gh.remote).map(([k, v]) => [k, v.text.trim()]));
    check('"Upload all local data" with empty tabs writes [] — never null',
      Object.values(texts).length === 4 && Object.values(texts).every(t => t === '[]'), JSON.stringify(texts));
    await ctx.close(); }

  // ── 6. The 422 split: sha conflicts still merge ─────────────────────
  // A device that has synced before (it knows an older sha), so this is a
  // conflict to merge, not a first sync to ask about (sync-resolver suite).
  { const gh = fakeGitHub({ 'data/books.json': { sha: 'theirs', text: JSON.stringify([{ ...BOOK, id: 1750000000005, title: 'Other' }]) } });
    const { ctx, page } = await open(browser, { gh, seed: { books: [BOOK], ls: { 'booklogger.data.data/books.json': [BOOK],
      'booklogger.sha.data/books.json': 'older', 'booklogger.queue': ['data/books.json'] } } });
    await page.waitForTimeout(2500);
    const titles = JSON.parse(gh.remote['data/books.json'].text).map(b => b.title).sort();
    check('a genuine sha conflict still merges both sides by id', titles.join() === 'Emma,Other' && (await status(page)).status === 'ok', titles.join());
    await ctx.close(); }

  // ── 7. A file past GitHub's 1 MB read limit is reported, not swallowed ──
  { const gh = fakeGitHub({});
    gh.remote['data/books.json'] = { sha: 'big', text: '' };       // what the API sends back: empty content
    const { ctx, page } = await open(browser, { gh, seed: { books: [BOOK] } });
    await page.waitForTimeout(1500);
    const s = await status(page), p = await problem(page);
    check('an unreadable (over-1MB) file surfaces as an error instead of silence', s.status === 'error' && /SyntaxError/.test(s.err || ''), JSON.stringify(s));
    check('and the panel names the likely cause', /1 MB/.test(p.text), p.text.slice(0, 160));
    check('without having wiped the local library', await page.evaluate(() => books.length) === 1);
    await ctx.close(); }

  console.log(results.join('\n'));
  const f = results.filter(r => r.startsWith('FAIL')).length;
  console.log(`\n${results.length - f}/${results.length} checks passed`);
  await browser.close(); process.exit(f ? 1 : 0);
})().catch(e => { console.log(results.join('\n')); console.error('\nSUITE ERROR:', e.message); process.exit(2); });
