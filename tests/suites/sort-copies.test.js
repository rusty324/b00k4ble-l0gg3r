// "Most copies" sort on Books, Movies & TV and Games.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();

// Ids run against the expected order, so "newest added" cannot pass for it.
const library = (copy) => [
  { id: 1700000000001, title: 'Three', copies: [copy(1), copy(2), copy(3)] },
  { id: 1700000000002, title: 'Alpha', copies: [copy(1), copy(2)] },
  { id: 1700000000003, title: 'The Beta', copies: [copy(1), copy(2)] },
  { id: 1700000000004, title: 'Single', copies: [copy(1)] },
];
const WANT = 'Three,Alpha,The Beta,Single';
const BOOKS = library(n => ({ id: `c${n}`, format: 'physical', edition: `Edition ${n}` })).map(b => ({ ...b, author: 'A. Writer', status: 'read' }));
const MEDIA = library(n => ({ id: `c${n}`, format: 'bluray', edition: `Edition ${n}` })).map(m => ({ ...m, type: 'movie', status: 'watched' }));
MEDIA.push({ id: 1700000000005, title: 'No copies', type: 'movie', status: 'watched' });
const GAMES = library(n => ({ id: `c${n}`, platform: 'pc', format: 'digital', edition: `Edition ${n}` })).map(g => ({ ...g, status: 'played' }));

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, locale: 'en-US' });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route('**/openlibrary.org/**', r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(([b, m, g]) => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify(b));
    localStorage.setItem('mediaLibrary', JSON.stringify(m));
    localStorage.setItem('videoGames', JSON.stringify(g));
    localStorage.setItem('bookWishlist', '[]');
    localStorage.setItem('activeTab', 'books'); localStorage.setItem('viewMode', 'card');
  }, [BOOKS, MEDIA, GAMES]);
  const open = async () => { await page.goto(BASE + '/index.html'); await page.waitForTimeout(600); };
  const bookOrder = () => page.evaluate(() => _filteredCache.map(b => b.title).join());
  const shown = kind => page.evaluate(k => _shownIds[k].map(id => (k === 'media' ? mediaLibrary : videoGames).find(r => r.id === id).title).join(), kind);
  await open();

  await page.selectOption('#sortSelect', { label: 'Most copies' }); await page.waitForTimeout(150);
  check('books: most copies first, ties by title', await bookOrder() === WANT, await bookOrder());
  check('and the first card is the one with most', (await page.locator('#booksGrid .book-card').first().innerText()).includes('Three'));

  await page.evaluate(() => switchTab('media')); await page.waitForTimeout(200);
  await page.getByLabel('Sort movies and TV shows').selectOption({ label: 'Most copies' }); await page.waitForTimeout(150);
  check('movies: same order, no copies last', await shown('media') === WANT + ',No copies', await shown('media'));
  check('movies: the menu shows the choice', await page.getByLabel('Sort movies and TV shows').inputValue() === 'copies-desc');

  await page.evaluate(() => switchTab('games')); await page.waitForTimeout(200);
  await page.getByLabel('Sort video games').selectOption({ label: 'Most copies' }); await page.waitForTimeout(150);
  check('games: same order', await shown('games') === WANT, await shown('games'));
  check('games: the menu shows the choice', await page.getByLabel('Sort video games').inputValue() === 'copies-desc');

  await open();
  await page.evaluate(() => switchTab('books')); await page.waitForTimeout(200);
  check('remembered on all three tabs', await page.evaluate(() =>
    document.getElementById('sortSelect').value === 'copies-desc' && mediaSort === 'copies-desc' && gameSort === 'copies-desc'));
  check('and the books list is in that order', await bookOrder() === WANT, await bookOrder());

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
