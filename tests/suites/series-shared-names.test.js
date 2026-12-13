// The series and sub-series fields share one pool of names: a series name is
// offered as a sub-series and the other way round, and either takes the
// library's spelling of a name the other already uses.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const bk = (n, title, extra = {}) => ({ id: 1700000000000 + n, title, author: 'A', status: 'want', copies: [{ id: 'c', format: 'ebook' }], ...extra });
const BOOKS = [
  bk(1, 'The Final Empire', { series: 'Cosmere #1', subseries: 'Mistborn #1' }),
  bk(2, 'Steelheart', { series: 'Reckoners #1' }),
];
const MEDIA = [{ id: 1700000000101, title: 'Iron Man', type: 'movie', status: 'watched', series: 'Marvel #1', subseries: 'Phase One #1', copies: [{ format: 'bluray' }] }];
const GAMES = [{ id: 1700000000201, title: 'Mass Effect', status: 'completed', series: 'Mass Effect #1', subseries: 'Shepherd Trilogy #1', copies: [{ id: 'b', platform: 'pc', store: 'steam' }] }];

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 900 } });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route(/openlibrary\.org|themoviedb/, r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => d.accept());
  await page.addInitScript(([b, m, g]) => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify(b)); localStorage.setItem('mediaLibrary', JSON.stringify(m));
    localStorage.setItem('videoGames', JSON.stringify(g)); localStorage.setItem('bookWishlist', '[]');
  }, [BOOKS, MEDIA, GAMES]);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(700);
  const opts = id => page.evaluate(i => [...document.querySelectorAll(`#${i} option`)].map(o => o.value).sort().join('|'), id);
  const ALL = { books: 'Cosmere|Mistborn|Reckoners', media: 'Marvel|Phase One', games: 'Mass Effect|Shepherd Trilogy' };

  await page.evaluate(() => openEditModal(1700000000002)); await page.waitForTimeout(200);
  check('book form: series box also offers sub-series names', await opts('dl-series') === ALL.books, await opts('dl-series'));
  check('book form: sub-series box also offers series names', await opts('f-dl-subseries') === ALL.books, await opts('f-dl-subseries'));
  // typing a series name, lower-cased, into the sub-series takes the library's spelling
  await page.fill('#f-series', 'Reckoners'); await page.fill('#f-subseries', 'cosmere');
  await page.evaluate(() => saveBook()); await page.waitForTimeout(300);
  const saved = await page.evaluate(() => books.find(b => b.id === 1700000000002));
  check('a series name typed as a sub-series takes its spelling', saved.subseries === 'Cosmere', JSON.stringify(saved));
  await page.evaluate(() => closeModal());

  await page.evaluate(() => openMediaModal(1700000000101)); await page.waitForTimeout(200);
  check('movie form: both lists hold both kinds of name', await opts('m-dl-series') === ALL.media && await opts('m-dl-subseries') === ALL.media,
    await opts('m-dl-series') + ' / ' + await opts('m-dl-subseries'));
  await page.evaluate(() => closeMediaModal());
  await page.evaluate(() => openGameModal(1700000000201)); await page.waitForTimeout(200);
  check('game form: both lists hold both kinds of name', await opts('g-dl-series') === ALL.games && await opts('g-dl-subseries') === ALL.games,
    await opts('g-dl-series') + ' / ' + await opts('g-dl-subseries'));
  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
