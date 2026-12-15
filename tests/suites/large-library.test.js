// A big library stays quick, without changing what is shown or synced:
// - refresh reads a collection file only when the folder listing says its
//   sha moved (it used to download every file in full on every open);
// - the Series view groups the library in one pass, and still finds every
//   book of each series;
// - finished-month labels come from one cached formatter and read as before.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const b64 = s => Buffer.from(s).toString('base64');
const unb64 = s => Buffer.from(s, 'base64').toString('utf8');

// 1,200 books in 108 series, a few spelled differently ("Saga 3" vs "saga 3").
const BOOKS = Array.from({ length: 1200 }, (_, i) => ({
  id: 1700000000000 + i, title: `Book ${i}`, author: `Author ${i % 50}`, status: i % 3 ? 'read' : 'want',
  finished: i % 3 ? `2024-${String(1 + (i % 12)).padStart(2, '0')}` : undefined, formats: ['physical'],
  ...(i % 10 ? { series: `${i % 7 ? 'Saga' : 'saga'} ${i % 120} #${1 + Math.floor(i / 120)}` } : {}),
}));

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ locale: 'en-US' });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  const remote = {}; const asked = []; let n = 0;
  await ctx.route('https://api.github.com/**', async r => {
    const req = r.request(); const url = req.url(); asked.push(`${req.method()} ${url}`);
    const m = new URL(url).pathname.match(/^\/repos\/[^/]+\/[^/]+(?:\/contents\/?(.*))?$/);
    const path = m && m[1] ? decodeURIComponent(m[1]) : '';
    if (m && m[0].indexOf('/contents') < 0) return r.fulfill({ status: 200, contentType: 'application/json', body: '{"private":true}' });
    if (req.method() === 'GET') {
      if (path === 'data') {
        const list = Object.entries(remote).filter(([p]) => p.startsWith('data/')).map(([p, f]) => ({ name: p.slice(5), path: p, sha: f.sha, type: 'file' }));
        return r.fulfill({ status: 200, contentType: 'application/json', body: J(list) });
      }
      const f = remote[path];
      return f ? r.fulfill({ status: 200, contentType: 'application/json', body: J({ sha: f.sha, content: b64(f.text) }) })
               : r.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"Not Found"}' });
    }
    const body = JSON.parse(req.postData()); const f = remote[path];
    if (f && body.sha !== f.sha) return r.fulfill({ status: 409, contentType: 'application/json', body: '{"message":"does not match"}' });
    const sha = 's' + (++n); remote[path] = { sha, text: unb64(body.content) };
    return r.fulfill({ status: 201, contentType: 'application/json', body: J({ content: { sha } }) });
  });
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(b => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify(b));
    for (const k of ['mediaLibrary', 'bookWishlist', 'videoGames']) localStorage.setItem(k, '[]');
    localStorage.setItem('activeTab', 'books'); localStorage.setItem('viewMode', 'card');
  }, BOOKS);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(800);

  // ── Series view: one pass, same members ─────────────────────────────
  await page.evaluate(() => setView('series')); await page.waitForTimeout(300);
  const ser = await page.evaluate(() => {
    const entries = seriesEntries(_filteredCache, document.getElementById('sortSelect').value).filter(e => e.kind === 'series');
    const bad = entries.filter(e => {
      const want = books.filter(b => seriesKey(splitSeries(b.series).name) === e.key).map(b => b.id).sort().join();
      return e.all.map(b => b.id).sort().join() !== want;
    });
    return { n: entries.length, bad: bad.map(e => e.key).slice(0, 3), tiles: document.querySelectorAll('#booksGrid .series-row, #booksGrid [data-series]').length };
  });
  check('Series view groups the library into its 108 series', ser.n === 108, J(ser));
  check("each series holds exactly the library's books of that series", ser.bad.length === 0, J(ser.bad));
  // A book added later shows up in its series (the grouping is rebuilt on change).
  const added = await page.evaluate(() => {
    books.push(normalizeBook({ id: 1800000000000, title: 'Late Arrival', series: 'Saga 5 #99', formats: ['ebook'] })); save(); render();
    const e = seriesEntries(_filteredCache, document.getElementById('sortSelect').value).find(x => x.key === seriesKey('Saga 5'));
    return !!e && e.all.some(b => b.id === 1800000000000);
  });
  check('a book saved afterwards joins its series', added);
  await page.evaluate(() => setView('card'));

  // ── Finished-month labels ───────────────────────────────────────────
  const lab = await page.evaluate(() => ['2024-06', '1999-12', ''].map(f => [finishedLabel(f),
    f ? new Date(+f.slice(0, 4), +f.slice(5) - 1, 1).toLocaleDateString(undefined, { month: 'short', year: 'numeric' }) : '']));
  check('finished-month labels read as before', lab.every(([a, b]) => a === b) && lab[0][0] === 'Jun 2024', J(lab));

  // ── Find duplicates' faster edit distance gives the same answers ─────
  const ed = await page.evaluate(() => {
    const ref = (a, b) => { if (a === b) return 1; const m = a.length, n = b.length; if (!m || !n) return 0;
      let p = Array.from({ length: n + 1 }, (_, j) => j);
      for (let i = 1; i <= m; i++) { const c = [i]; for (let j = 1; j <= n; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = c; }
      return 1 - p[n] / Math.max(m, n); };
    const words = ['', 'a', 'dune', 'dnue', 'harrypotter', 'harrypoter', 'thelordoftherings', 'lordoftherings', 'é', 'x'.repeat(150), 'y'.repeat(70) + 'x'];
    const bad = [];
    for (const a of words) for (const b of words) if (editRatio(a, b) !== ref(a, b)) bad.push([a.slice(0, 12), b.slice(0, 12)]);
    return { bad, keys: [dupTitleKey(null), dupTitleKey('The Hobbit'), dupTitleKey('the hobbit'), dupAuthorKey('Tolkien, J.R.R.'), dupAuthorKey('J. R. R. Tolkien')] };
  });
  check('edit distance matches the plain version on every pair', ed.bad.length === 0, J(ed.bad));
  check('title and author keys read as before', J(ed.keys) === J(['', 'hobbit', 'hobbit', 'j r r tolkien', 'j r r tolkien']), J(ed.keys));

  // ── Refresh skips files that did not change ─────────────────────────
  await page.evaluate(() => {
    localStorage.setItem('booklogger.datarepo', JSON.stringify({ owner: 'me', repo: 'data', branch: 'main' }));
    localStorage.setItem('booklogger.pat', 'ghp_test');
  });
  await page.reload(); await page.waitForTimeout(1500);
  await page.evaluate(() => { books[0].notes = 'first push'; save(); }); await page.waitForTimeout(1500);
  check('the library reached the repo', !!remote['data/books.json'] && JSON.parse(remote['data/books.json'].text).length === 1201,
    J(Object.keys(remote)));
  let from = asked.length;
  await page.evaluate(() => ghStore.refresh()); await page.waitForTimeout(500);
  const quiet = asked.slice(from);
  check('a refresh with nothing new lists the folder', quiet.some(a => /^GET .*\/contents\/data\?/.test(a)), J(quiet));
  check('and reads no collection file', !quiet.some(a => /\/contents\/data\/\w+\.json/.test(a)), J(quiet));

  remote['data/books.json'] = { sha: 'other-device', text: J([...JSON.parse(remote['data/books.json'].text),
    { id: 1900000000000, title: 'Added Elsewhere', author: 'X', status: 'want', formats: ['ebook'] }], null, 2) };
  from = asked.length;
  await page.evaluate(() => ghStore.refresh()); await page.waitForTimeout(800);
  const moved = asked.slice(from).filter(a => /\/contents\/data\/\w+\.json/.test(a));
  check('when another device changed books.json, only that file is read', moved.length === 1 && moved[0].includes('books.json'), J(moved));
  check("and the other device's book arrives", await page.evaluate(() => books.some(b => b.title === 'Added Elsewhere')));

  // A listing that fails falls back to reading every file, as before.
  remote['data/books.json'].sha = 'third'; remote['data/books.json'].text = remote['data/books.json'].text.replace('Added Elsewhere', 'Renamed Elsewhere');
  await ctx.route('https://api.github.com/repos/me/data/contents/data?*', r => r.fulfill({ status: 500, body: 'boom' }));
  from = asked.length;
  await page.evaluate(() => ghStore.refresh()); await page.waitForTimeout(800);
  check('if the folder listing fails, files are still read', await page.evaluate(() => books.some(b => b.title === 'Renamed Elsewhere')));
  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
  process.exit(finish() ? 1 : 0);
})().catch(crash);
