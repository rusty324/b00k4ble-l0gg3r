// Series from an ISBN lookup (js/scanner/series-lookup.js): Open Library's
// edition record is parsed into "Name #N"; Hardcover is asked only with a
// saved token and only when Open Library has no number; a series the user
// typed is never replaced. Open Library and Hardcover are both faked here.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;

const EXPANSE = '9780316129084';   // edition: "The expanse -- bk. 1"
const STORM   = '9780765326355';   // edition: name, no number; Hardcover has #1
const KK      = '9780756404741';   // edition: own series + a publisher's line
const HP      = '9780439708180';   // edition: no series; subjects carry series:Harry_Potter
const NONE    = '9780593135204';   // no series anywhere

const EDITIONS = {
  [EXPANSE]: { title: 'Leviathan wakes', series: ['The expanse -- bk. 1'] },
  [STORM]:   { title: 'The Way of Kings', series: ['The Stormlight Archive'] },
  [KK]:      { title: 'The Name of the Wind', series: ['The Kingkiller Chronicle, Day 1; Daw Books Collectors #1396'] },
  [HP]:      { title: "Harry Potter and the sorcerer's stone" },
  [NONE]:    { title: 'Project Hail Mary' },
};
const TITLES = { [EXPANSE]: 'Leviathan Wakes', [STORM]: 'The Way of Kings', [KK]: 'The Name of the Wind',
  [HP]: "Harry Potter and the Sorcerer's Stone", [NONE]: 'Project Hail Mary' };

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route('**/covers.openlibrary.org/**', r => r.abort());
  await ctx.route('**/www.googleapis.com/**', r => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  const asked = [];
  await ctx.route('**/openlibrary.org/**', r => {
    const u = r.request().url(); asked.push(u);
    const json = b => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: J(b) });
    if (u.includes('/api/books')) {
      const isbn = (u.match(/ISBN:(\d+)/) || [])[1];
      if (!TITLES[isbn]) return json({});
      return json({ [`ISBN:${isbn}`]: { title: TITLES[isbn], authors: [{ name: 'Someone' }],
        subjects: isbn === HP ? [{ name: 'Magic' }, { name: 'series:Harry_Potter' }] : [{ name: 'Fiction' }] } });
    }
    if (u.includes('/search.json')) return json({ docs: [] });   // the first-published year ask
    const m = u.match(/\/isbn\/(\d+)\.json/);
    if (m && EDITIONS[m[1]]) return json(EDITIONS[m[1]]);
    return r.fulfill({ status: 404, body: '' });
  });
  const hc = [];
  await ctx.route('**/api.hardcover.app/**', r => {
    const req = r.request(); const body = JSON.parse(req.postData() || '{}');
    hc.push({ auth: req.headers()['authorization'], body });
    const json = b => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: J(b) });
    if (/\bme\b/.test(body.query)) return json(req.headers()['authorization'] === 'Bearer good' ? { data: { me: [{ username: 'mike' }] } } : { errors: [{ message: 'invalid token' }] });
    if (body.variables && body.variables.isbn === STORM) return json({ data: { editions: [{ book: { book_series: [
      { position: null, featured: false, series: { name: 'The Cosmere' } },
      { position: 1.0, featured: true, series: { name: 'The Stormlight Archive' } }] } }] } });
    return json({ data: { editions: [] } });
  });

  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    for (const k of ['myLibrary', 'mediaLibrary', 'bookWishlist', 'videoGames']) localStorage.setItem(k, '[]');
    localStorage.setItem('activeTab', 'books');
  });
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(700);

  // ── 1. Parsing catalogue text ───────────────────────────────────────
  const parsed = await page.evaluate(() => Object.fromEntries([
    'The expanse -- bk. 1', 'The Mistborn Saga #1', 'The Stormlight Archive',
    'The Kingkiller Chronicle, Day 1; Daw Books Collectors #1396', 'Dungeon Crawler Carl ; 8', '(Discworld ; 3)',
    'His Dark Materials, v. 2', 'Murderbot Diaries, 1.5', 'The Hunger Games trilogy, book one', 'Penguin classics',
    'Fahrenheit 451', 'Harry Potter (2)',
  ].map(t => [t, seriesString(parseSeriesText(t))])));
  const want = {
    'The expanse -- bk. 1': 'The Expanse #1', 'The Mistborn Saga #1': 'The Mistborn Saga #1', 'The Stormlight Archive': 'The Stormlight Archive',
    'The Kingkiller Chronicle, Day 1; Daw Books Collectors #1396': 'The Kingkiller Chronicle #1', 'Dungeon Crawler Carl ; 8': 'Dungeon Crawler Carl #8',
    '(Discworld ; 3)': 'Discworld #3', 'His Dark Materials, v. 2': 'His Dark Materials #2', 'Murderbot Diaries, 1.5': 'Murderbot Diaries #1.5',
    'The Hunger Games trilogy, book one': 'The Hunger Games trilogy #1', 'Penguin classics': '', 'Fahrenheit 451': 'Fahrenheit 451', 'Harry Potter (2)': 'Harry Potter #2',
  };
  const bad = Object.keys(want).filter(k => parsed[k] !== want[k]).map(k => `${k} -> ${parsed[k]}`);
  check('catalogue series text parses into "Name #N"', !bad.length, bad.join(' | '));
  check('a split "Name ; 8" keeps its number; a publisher line (#1396, "classics") is dropped',
    parsed['Dungeon Crawler Carl ; 8'] === 'Dungeon Crawler Carl #8' && parsed['Penguin classics'] === '');

  // ── 2. lookupISBN carries the series, without a token ───────────────
  const r = await page.evaluate(async isbns => Object.fromEntries(await Promise.all(isbns.map(async i => [i, (await lookupISBN(i)) || {}]))), [EXPANSE, STORM, KK, HP, NONE]);
  check('Open Library edition series with a number', r[EXPANSE].series === 'The Expanse #1', J(r[EXPANSE]));
  check('…its own series, not the publisher\'s numbered line', r[KK].series === 'The Kingkiller Chronicle #1', r[KK].series);
  check('a name with no number is still filled', r[STORM].series === 'The Stormlight Archive', r[STORM].series);
  check('no edition series: a "series:" subject gives the name', r[HP].series === 'Harry Potter', r[HP].series);
  check('no series anywhere: empty, not an error', r[NONE].series === '' && r[NONE].title === 'Project Hail Mary', J(r[NONE]));
  check('Hardcover is not asked without a token', hc.length === 0, `${hc.length} requests`);
  const before = asked.length;
  await page.evaluate(i => lookupISBN(i), EXPANSE);
  check('a lookup with its series is cached (no new requests)', asked.length === before, `${asked.length - before} requests`);

  // ── 3. The token dialog ─────────────────────────────────────────────
  await page.evaluate(() => openHardcoverKeyModal());
  await page.fill('#hardcoverKeyInput', 'Bearer wrong'); await page.evaluate(() => saveHardcoverKey()); await page.waitForTimeout(200);
  const rejected = await page.evaluate(() => ({ msg: document.getElementById('hardcoverKeyStatus').textContent, stored: localStorage.getItem('hardcoverToken') }));
  check('a token Hardcover rejects is not saved', rejected.stored === null && /token|invalid/i.test(rejected.msg), J(rejected));
  await page.fill('#hardcoverKeyInput', 'Bearer good'); await page.evaluate(() => saveHardcoverKey()); await page.waitForTimeout(200);
  check('a good token is saved bare (without "Bearer ")', await page.evaluate(() => localStorage.getItem('hardcoverToken')) === 'good');
  check('and sent as a Bearer header', hc.some(x => x.auth === 'Bearer good'));
  await page.evaluate(() => closeHardcoverKeyModal());

  // ── 4. With a token: Hardcover fills the missing number ─────────────
  hc.length = 0;
  const r2 = await page.evaluate(async isbns => Object.fromEntries(await Promise.all(isbns.map(async i => [i, (await lookupISBN(i)) || {}]))), [EXPANSE, STORM, NONE]);
  check('a cached series without a number is asked of Hardcover once a token exists; the featured series wins',
    r2[STORM].series === 'The Stormlight Archive #1', r2[STORM].series);
  check('a series that already has a number does not ask Hardcover', !hc.some(x => x.body.variables && x.body.variables.isbn === EXPANSE));
  check('Hardcover knowing nothing leaves it empty', r2[NONE].series === '', r2[NONE].series);
  const n = hc.length;
  await page.evaluate(i => lookupISBN(i), NONE);
  check('…and it is not asked again for the same ISBN', hc.length === n, `${hc.length - n} more`);

  // ── 5. The form: typed series are kept ──────────────────────────────
  await page.click('#addBtn'); await page.waitForSelector('#modal.open');
  await page.fill('#f-ol', EXPANSE); await page.waitForSelector('#ol-ac .ac-item', { timeout: 5000 });
  await page.locator('#ol-ac .ac-item').first().click(); await page.waitForTimeout(300);
  const f1 = await page.evaluate(() => [document.getElementById('f-series').value, document.getElementById('f-seriesIndex').value]);
  check('an ISBN pick fills series name and number', J(f1) === J(['The Expanse', '1']), J(f1));
  await page.fill('#f-ol', KK); await page.waitForSelector('#ol-ac .ac-item', { timeout: 5000 });
  await page.locator('#ol-ac .ac-item').first().click(); await page.waitForTimeout(300);
  const f2 = await page.evaluate(() => [document.getElementById('f-series').value, document.getElementById('f-seriesIndex').value]);
  check('a second pick replaces what the first lookup filled', J(f2) === J(['The Kingkiller Chronicle', '1']), J(f2));
  await page.fill('#f-series', 'My Own Series'); await page.fill('#f-seriesIndex', '7');
  await page.fill('#f-ol', EXPANSE); await page.waitForSelector('#ol-ac .ac-item', { timeout: 5000 });
  await page.locator('#ol-ac .ac-item').first().click(); await page.waitForTimeout(300);
  const f3 = await page.evaluate(() => [document.getElementById('f-series').value, document.getElementById('f-seriesIndex').value]);
  check('a series the user typed is not replaced by a lookup', J(f3) === J(['My Own Series', '7']), J(f3));
  await page.evaluate(() => closeModal());

  // ── 6. Barcode scan: review form and quick add ──────────────────────
  await page.evaluate(() => { scanKeepGoing = false; });
  await page.evaluate(code => acceptScannedCode(code), EXPANSE); await page.waitForTimeout(600);
  const sc = await page.evaluate(() => [document.getElementById('f-series').value, document.getElementById('f-seriesIndex').value]);
  check('a scanned ISBN fills the series in the review form', J(sc) === J(['The Expanse', '1']), J(sc));
  await page.evaluate(() => closeModal());
  await page.evaluate(() => { scanKeepGoing = true; });
  await page.evaluate(code => acceptScannedCode(code), STORM); await page.waitForTimeout(600);
  const quick = await page.evaluate(i => (books.find(b => bookIsbns(b).has(i)) || {}).series, STORM);
  check('a quick-added scan saves its series', quick === 'The Stormlight Archive #1', quick);
  await page.evaluate(() => { scanKeepGoing = false; });

  // ── 7. Removing the token ───────────────────────────────────────────
  await page.evaluate(() => { openHardcoverKeyModal(); clearHardcoverKey(); closeHardcoverKeyModal(); });
  check('Remove clears the token', await page.evaluate(() => localStorage.getItem('hardcoverToken')) === null);

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  await browser.close(); process.exit(finish() ? 1 : 0);
})().catch(crash);
