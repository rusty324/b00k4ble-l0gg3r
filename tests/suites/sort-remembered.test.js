// Each library opens on the sort it was last left on.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();

const BOOKS = [
  { id: 1700000000001, title: 'Dune', author: 'Frank Herbert', status: 'read', formats: ['physical'] },
  { id: 1700000000002, title: 'Emma', author: 'Jane Austen', status: 'read', formats: ['ebook'] },
];

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, locale: 'en-US' });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route('**/openlibrary.org/**', r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(b => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify(b));
    for (const k of ['mediaLibrary', 'bookWishlist', 'videoGames']) localStorage.setItem(k, '[]');
    localStorage.setItem('activeTab', 'books'); localStorage.setItem('viewMode', 'card');
  }, BOOKS);
  const open = async () => { await page.goto(BASE + '/index.html'); await page.waitForTimeout(600); };
  await open();

  check('first visit uses the defaults', await page.evaluate(() =>
    document.getElementById('sortSelect').value === 'added-desc' && mediaSort === 'added-desc' && gameSort === 'added-desc' && wishlistSort === 'title-asc'));

  await page.selectOption('#sortSelect', 'title-desc'); await page.waitForTimeout(150);
  await page.evaluate(() => { setMediaSort('title-asc'); setGameSort('rating-desc'); setWishlistSort('added-asc'); });
  await open();
  check('books reopen on the last sort', await page.evaluate(() => document.getElementById('sortSelect').value) === 'title-desc');
  check('and actually apply it', (await page.locator('#booksGrid .book-card .book-title, #booksGrid .book-card').first().innerText()).includes('Emma'));
  check('movies, games and wishlist each keep their own', await page.evaluate(() =>
    mediaSort === 'title-asc' && gameSort === 'rating-desc' && wishlistSort === 'added-asc'));

  // Series mode keeps its own sort.
  await page.evaluate(() => setView('series')); await page.waitForTimeout(200);
  await page.selectOption('#sortSelect', 'entries-name'); await page.waitForTimeout(150);
  await open();
  check('series sort is remembered on its own', await page.evaluate(() => document.getElementById('sortSelect').value) === 'entries-name');
  await page.evaluate(() => setView('card')); await page.waitForTimeout(200);
  check('back in card view, the book sort is still there', await page.evaluate(() => document.getElementById('sortSelect').value) === 'title-desc');

  // A saved value that no longer exists falls back.
  await page.evaluate(() => localStorage.setItem('sortPrefs', JSON.stringify({ books: 'gone', media: 'gone', games: 5, wishlist: null })));
  await open();
  check('an unknown saved sort falls back to the default', await page.evaluate(() =>
    document.getElementById('sortSelect').value === 'added-desc' && mediaSort === 'added-desc' && gameSort === 'added-desc' && wishlistSort === 'title-asc'));

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
