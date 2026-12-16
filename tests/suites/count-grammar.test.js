// Counts read right at 0, 1 and 2: "Select this book" for a one-book
// series, no "1 books", no "0 of 1 read", and import dialogs in the singular.
const { launch, BASE, reporter, pickView } = require('../lib');
const { check, finish, crash } = reporter();
let nextId = 1700000000001;
const bk = (title, series, extra = {}) => ({ id: nextId++, title, author: 'Ann Writer', status: 'want', formats: ['ebook'], ...(series ? { series } : {}), ...extra });

const ONE = [bk('Solo Adventure', 'Solo Saga #1')];
const TWO = [bk('Pair One', 'Pair Saga #1'), bk('Pair Two', 'Pair Saga #2', { status: 'read' }), bk('Single Read', 'Read Saga #1', { status: 'read' })];

async function open(browser, books, viewport, mobile) {
  const ctx = await browser.newContext({ viewport, ...(mobile ? { isMobile: true, hasTouch: true } : {}) });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route('**/openlibrary.org/**', r => r.abort());
  await ctx.route('**/googleapis.com/**', r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(b => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify(b)); localStorage.setItem('mediaLibrary', '[]');
    localStorage.setItem('videoGames', '[]'); localStorage.setItem('bookWishlist', '[]');
    localStorage.setItem('activeTab', 'books'); localStorage.setItem('viewMode', 'series');
  }, books);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(700);
  await pickView(page, 'series'); await page.waitForTimeout(200);
  return { ctx, page, errors };
}
const flat = t => t.replace(/\s+/g, ' ').trim();
const block = (page, name) => page.locator('.series-block', { hasText: name }).first();

(async () => {
  const browser = await launch();
  const errors = [];

  // ── One book, desktop ─────────────────────────────────────────────
  { const { ctx, page, errors: e } = await open(browser, ONE, { width: 1280, height: 900 }); errors.push(...e);
    check('the plural helper', await page.evaluate(() => [plural(0, 'book'), plural(1, 'book'), plural(2, 'book'), plural(1, 'copy', 'copies'), plural(3, 'copy', 'copies')].join('|'))
      === '0 books|1 book|2 books|1 copy|3 copies');
    const summary = flat(await page.innerText('#booksSummary'));
    check('the summary says "1 entry · 1 book"', summary === '1 entry · 1 book', summary);
    const row = flat(await block(page, 'Solo Saga').locator('.series-row').innerText());
    check('a one-book row says "1 book" and "unread", not "0 of 1 read"', /\b1 book\b/.test(row) && !/1 books/.test(row) && /unread/.test(row) && !/of 1 read/.test(row), row);
    await block(page, 'Solo Saga').locator('.series-chev').click(); await page.waitForTimeout(150);
    const btn = flat(await block(page, 'Solo Saga').locator('[data-series-select]').innerText());
    check('the inline button says "Select this book"', btn === 'Select this book', btn);

    // Import of one book: both dialogs in the singular.
    const dialogs = [];
    page.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
    await page.evaluate(() => {
      const file = new File([JSON.stringify([{ id: 1700000000001, title: 'Solo Adventure', author: 'Ann Writer', status: 'want' }])], 'b.json', { type: 'application/json' });
      importData({ target: { files: [file] } });
    });
    await page.waitForTimeout(400);
    check('import confirm says "Import 1 book?"', /^Import 1 book\?/.test(dialogs[0] || ''), dialogs[0]);
    check('import result says "0 new books (1 duplicate skipped)"', dialogs[1] === 'Imported 0 new books (1 duplicate skipped).', dialogs[1]);
    await ctx.close(); }

  // ── Two books and a read single, desktop ──────────────────────────
  { const { ctx, page, errors: e } = await open(browser, TWO, { width: 1280, height: 900 }); errors.push(...e);
    const pair = flat(await block(page, 'Pair Saga').locator('.series-row').innerText());
    check('a two-book row says "2 books" and "1 of 2 read"', /\b2 books\b/.test(pair) && /1 of 2 read/.test(pair), pair);
    const single = flat(await block(page, 'Read Saga').locator('.series-row').innerText());
    check('a read one-book series says "read", not "1 of 1 read"', /\bread\b/.test(single) && !/unread/.test(single) && !/of 1 read/.test(single), single);
    await block(page, 'Pair Saga').locator('.series-chev').click(); await page.waitForTimeout(150);
    const btn = flat(await block(page, 'Pair Saga').locator('[data-series-select]').innerText());
    check('two books: "Select these 2 books"', btn === 'Select these 2 books', btn);
    await ctx.close(); }

  // ── One book, phone sheet (the reported screen) ───────────────────
  { const { ctx, page, errors: e } = await open(browser, ONE, { width: 390, height: 844 }, true); errors.push(...e);
    await block(page, 'Solo Saga').locator('.series-name').click(); await page.waitForTimeout(250);
    const label = flat(await page.innerText('#seriesBody .series-label'));
    check('the sheet header says "1 book · unread"', label === '1 book · unread', label);
    const btn = flat(await page.innerText('#seriesBody [data-series-select]'));
    check('the sheet button says "Select this book"', btn === 'Select this book', btn);
    await page.locator('#seriesBody [data-series-select]').click(); await page.waitForTimeout(200);
    check('…and it still selects the book', await page.evaluate(() => bulkActive() && _bulk.ids.size === 1));
    const bar = flat(await page.innerText('#bulkCount'));
    check('the bulk bar says "1 book selected"', bar === '1 book selected', bar);
    await ctx.close(); }

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
