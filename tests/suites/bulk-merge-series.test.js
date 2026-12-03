// Selection bar → Merge (any kind) and Set series (books), js/app/bulk-edit.js.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const bk = (n, title, extra = {}) => ({ id: 1700000000000 + n, title, author: 'Ann Leckie', status: 'want', copies: [{ id: 'c', format: 'ebook' }], ...extra });
const BOOKS = [
  bk(1, 'Ancillary Justice'), bk(2, 'Ancillary Sword'), bk(3, 'Ancillary Mercy', { series: 'Imperial Radch #9' }),
  bk(4, 'Provenance', { series: 'imperial radch' }),
  bk(5, 'Ancillary Justice (audio)', { copies: [{ id: 'a', format: 'audio', narrator: 'Adjoa Andoh' }] }),
  bk(6, 'Ancillary Justice (print)', { copies: [{ id: 'p', format: 'physical', isbn: '9780316246620' }], rating: 5 }),
  bk(7, 'Imperial Radch Short', { series: 'Imperial Radch' }),
];
const GAMES = [
  { id: 1700000000201, title: 'Hades', status: 'want', copies: [{ id: 's', platform: 'pc', store: 'steam' }] },
  { id: 1700000000202, title: 'Hades II', status: 'want', copies: [{ id: 'x', platform: 'switch' }] },
];

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route(/openlibrary\.org/, r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(([b, g]) => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify(b)); localStorage.setItem('mediaLibrary', '[]');
    localStorage.setItem('videoGames', JSON.stringify(g)); localStorage.setItem('bookWishlist', '[]');
    localStorage.setItem('activeTab', 'books'); localStorage.setItem('viewMode', 'card');
  }, [BOOKS, GAMES]);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(800);
  const book = n => page.evaluate(id => books.find(b => b.id === id), 1700000000000 + n);
  const vis = sel => page.locator(sel).isVisible();

  // ── Set series ─────────────────────────────────────────────────────
  await page.evaluate(() => startBulk('books', [1700000000002, 1700000000001, 1700000000003]));
  check('books: Set series and Merge are on the bar', await vis('#bulkSeriesBtn') && await vis('#bulkMergeBtn'));
  check('…and the games-only store buttons are not', !(await vis('#bulkStoreBtn')) && !(await vis('#bulkOpensBtn')));
  await page.click('#bulkSeriesBtn'); await page.waitForTimeout(100);
  await page.fill('#bulkSeriesInput', 'IMPERIAL RADCH');
  await page.click('label.bulk-check');
  await page.fill('#bulkSeriesStart', '1');
  await page.click('#bulkModal button:has-text("Set")'); await page.waitForTimeout(200);
  const s = [await book(2), await book(1), await book(3)].map(b => b.series);
  check('numbered in the order selected, with the library\'s spelling of the name', J(s) === J(['Imperial Radch #1', 'Imperial Radch #2', 'Imperial Radch #3']), J(s));
  await page.evaluate(() => { endBulk(); startBulk('books', [1700000000004, 1700000000003]); });
  await page.click('#bulkSeriesBtn'); await page.waitForTimeout(100);
  check('the name shared by the selection is filled in', await page.inputValue('#bulkSeriesInput') === 'Imperial Radch', await page.inputValue('#bulkSeriesInput'));
  await page.fill('#bulkSeriesInput', 'Radch Universe');
  await page.click('#bulkModal button:has-text("Set")'); await page.waitForTimeout(200);
  check('unnumbered, each keeps the number it had', (await book(3)).series === 'Radch Universe #3' && (await book(4)).series === 'Radch Universe', J([(await book(3)).series, (await book(4)).series]));
  await page.click('#bulkSeriesBtn'); await page.fill('#bulkSeriesInput', '');
  await page.click('#bulkModal button:has-text("Set")'); await page.waitForTimeout(200);
  check('blank takes them out of their series', !(await book(3)).series && !(await book(4)).series);
  await page.evaluate(() => endBulk());

  // ── Merge (books) ──────────────────────────────────────────────────
  await page.evaluate(() => startBulk('books', [1700000000005]));
  check('Merge needs two or more', await page.locator('#bulkMergeBtn').isDisabled());
  await page.evaluate(() => { toggleBulk(1700000000006); toggleBulk(1700000000001); });
  check('…and is offered with three', !(await page.locator('#bulkMergeBtn').isDisabled()));
  await page.click('#bulkMergeBtn'); await page.waitForTimeout(150);
  check('the merge dialog opens with a title choice', await page.locator('#dupesModal.open').count() === 1 &&
    await page.locator('input[name="merge-title"]').count() === 3);
  await page.locator('.merge-choice label').filter({ hasText: /^\s*Ancillary Justice\s*$/ }).click();
  await page.click('#dupesBody .detail-actions button:has-text("Merge")'); await page.waitForTimeout(300);
  const left = await page.evaluate(() => books.filter(b => /Ancillary Justice/.test(b.title)));
  check('three books become one, titled as chosen', left.length === 1 && left[0].title === 'Ancillary Justice', J(left.map(b => b.title)));
  check('…holding every copy', J(left[0].copies.map(c => c.format).sort()) === J(['audio', 'ebook', 'physical']), J(left[0].copies));
  check('…with the best rating', left[0].rating === 5);
  check('the dialog closes; the merged book stays selected, still in select mode', await page.locator('#dupesModal.open').count() === 0 &&
    await page.evaluate(id => bulkActive() && document.getElementById('bulkCount').textContent.startsWith('1 '), left[0].id));
  check('a banner says what happened', /Merged 3 books/.test(await page.locator('body').innerText()));
  await page.evaluate(() => endBulk());

  // cancelling changes nothing
  await page.evaluate(() => startBulk('books', [1700000000002, 1700000000007]));
  await page.click('#bulkMergeBtn'); await page.waitForTimeout(150);
  await page.click('#dupesBody button:has-text("Cancel")'); await page.waitForTimeout(150);
  check('Cancel closes the dialog and keeps both books and the selection',
    await page.locator('#dupesModal.open').count() === 0 && await page.evaluate(() => books.length) === 5 && await page.evaluate(() => bulkActive()));
  await page.evaluate(() => endBulk());

  // ── Games: Merge, no Set series ────────────────────────────────────
  await page.evaluate(() => { switchTab('games'); startBulk('games', [1700000000201, 1700000000202]); }); await page.waitForTimeout(200);
  check('games: no Set series', !(await vis('#bulkSeriesBtn')));
  await page.click('#bulkMergeBtn'); await page.waitForTimeout(150);
  await page.click('#dupesBody .detail-actions button:has-text("Merge")'); await page.waitForTimeout(300);
  const g = await page.evaluate(() => videoGames);
  check('games merge into one with both copies', g.length === 1 && g[0].copies.length === 2, J(g));

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
