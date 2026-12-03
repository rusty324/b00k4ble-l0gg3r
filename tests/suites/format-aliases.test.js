// Other apps' format names (core.js BOOK_FORMAT_ALIAS): an Audiobookshelf
// export says "audiobook", Goodreads "Hardcover", Calibre "EPUB". They become
// the app's own copies, and a book imported before this was understood (left
// with no copy, its cover still on Audiobookshelf) is repaired as an audiobook.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route(/openlibrary\.org/, r => r.abort());
  await ctx.route('**/api/items/**', r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    for (const k of ['mediaLibrary', 'videoGames', 'bookWishlist']) localStorage.setItem(k, '[]');
    localStorage.setItem('myLibrary', JSON.stringify([
      { id: 1700000000001, title: '14', author: 'Peter Clines', status: 'read', copies: [{ id: 'p', format: 'physical', isbn: '9781603932448' }] },
      // imported before the fix: no copy left, cover on Audiobookshelf
      { id: 1700000000002, title: '14', author: 'Peter Clines', series: 'Threshold Universe #1', copies: [], coverUrl: '/api/items/74b3/cover' },
    ]));
    localStorage.setItem('activeTab', 'books');
  });
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(800);

  const f = await page.evaluate(() => {
    const N = x => formatsOf(normalizeBook({ id: 1, title: 'X', ...x }));
    return { abs: N({ formats: ['audiobook'] }), many: N({ formats: ['Hardcover', 'EPUB', 'Audible'] }), copy: N({ copies: [{ format: 'Audiobook' }] }),
      both: N({ formats: ['audio', 'audiobook'] }), plain: N({ copies: [] }) };
  });
  check('"audiobook" (Audiobookshelf) becomes an audiobook copy', J(f.abs) === '["audio"]', J(f));
  check('Hardcover / EPUB / Audible map to physical / ebook / audio', J(f.many) === '["physical","ebook","audio"]', J(f.many));
  check('a copy written "Audiobook" is kept', J(f.copy) === '["audio"]');
  check('two names for one format make one copy', J(f.both) === '["audio"]');
  check('a book with no copy and no Audiobookshelf cover stays without one', J(f.plain) === '[]');
  check('an earlier Audiobookshelf import with no copy is repaired as an audiobook',
    J(await page.evaluate(() => formatsOf(books.find(b => b.id === 1700000000002)))) === '["audio"]');

  await page.evaluate(() => openDuplicates()); await page.waitForTimeout(150);
  const grp = page.locator('#dupesBody .dup-group', { hasText: 'Peter Clines' });
  check('Find duplicates lists the audiobook', /Audiobook/.test(await grp.textContent()), await grp.textContent());
  await grp.locator('button', { hasText: 'Merge into one title' }).click(); await page.waitForTimeout(150);
  await page.click('#dupesBody .detail-actions button:has-text("Merge")'); await page.waitForTimeout(300);
  const m = await page.evaluate(() => books.map(b => [formatsOf(b).sort(), b.series]));
  check('merging keeps both the print copy and the audiobook', J(m) === J([[['audio', 'physical'], 'Threshold Universe #1']]), J(m));

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
