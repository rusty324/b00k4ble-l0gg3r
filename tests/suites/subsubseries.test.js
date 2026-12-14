// A third nesting level under series > sub-series: `subsubseries` ("Era 1" in
// Mistborn in the Cosmere). Form fields on Books, Movies & TV and Games,
// the shared name pool, the series line, search, merge, and the rule that it
// needs a sub-series (which needs a series).
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const bk = (n, title, extra = {}) => ({ id: 1700000000000 + n, title, author: 'A', status: 'want', copies: [{ id: 'c', format: 'ebook' }], ...extra });
const BOOKS = [
  bk(1, 'The Final Empire', { series: 'Cosmere #1', subseries: 'Mistborn #1', subsubseries: 'Era 1 #1' }),
  bk(2, 'Elantris', { series: 'Cosmere #5', subseries: 'Elantris Saga #1' }),
  bk(3, 'Orphan', { series: 'Solo #1', subsubseries: 'Lost #1' }),                 // no sub-series: dropped
];
const MEDIA = [{ id: 1700000000101, title: 'Iron Man', type: 'movie', status: 'watched', series: 'Marvel #1', subseries: 'Phase One #1', subsubseries: 'Tony #1', copies: [{ format: 'bluray' }] }];
const GAMES = [{ id: 1700000000201, title: 'Mass Effect', status: 'completed', series: 'Mass Effect #1', subseries: 'Shepherd #1', subsubseries: 'Act 1 #1', copies: [{ id: 'b', platform: 'pc', store: 'steam' }] }];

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
  const val = id => page.inputValue('#' + id);
  const opts = id => page.evaluate(i => [...document.querySelectorAll(`#${i} option`)].map(o => o.value).sort().join('|'), id);
  const bookById = n => page.evaluate(i => books.find(b => b.id === i), 1700000000000 + n);

  check('a sub-sub-series without a sub-series is dropped', (await bookById(3)).subsubseries === undefined || (await bookById(3)).subsubseries === '', JSON.stringify(await bookById(3)));
  check('the series line shows all three levels', await page.evaluate(() => seriesLine(books[0])) === 'Cosmere #1 · Mistborn #1 · Era 1 #1');
  check('search finds a title by its sub-sub-series', await page.evaluate(() => books.find(b => b.id === 1700000000001)._searchStr.includes('era 1')));

  await page.evaluate(() => openEditModal(1700000000001)); await page.waitForTimeout(200);
  check('book form fills the third level', await val('f-subsubseries') === 'Era 1' && await val('f-subsubseriesIndex') === '1');
  check('its suggestions are the shared pool of every level', await opts('f-dl-subsubseries') === 'Cosmere|Elantris Saga|Era 1|Mistborn|Solo', await opts('f-dl-subsubseries'));
  await page.fill('#f-subsubseries', 'elantris saga'); await page.fill('#f-subsubseriesIndex', '2');
  await page.evaluate(() => saveBook()); await page.waitForTimeout(300);
  check('saved, taking the library spelling of an existing name and its number', (await bookById(1)).subsubseries === 'Elantris Saga #2', JSON.stringify(await bookById(1)));
  // clearing the sub-series clears the level under it
  await page.evaluate(() => openEditModal(1700000000001)); await page.waitForTimeout(200);
  await page.fill('#f-subseries', ''); await page.fill('#f-subseriesIndex', '');
  await page.evaluate(() => saveBook()); await page.waitForTimeout(300);
  const cleared = await bookById(1);
  check('clearing the sub-series clears the sub-sub-series too', !cleared.subseries && !cleared.subsubseries, JSON.stringify(cleared));

  // re-arranging the levels: ↑ ↓ swap name and number between rows
  await page.evaluate(() => openEditModal(1700000000002)); await page.waitForTimeout(200);
  check('first level has no ↑, last has no ↓', await page.isDisabled('[data-series-move="f:0:-1"]') && await page.isDisabled('[data-series-move="f:2:1"]') && !(await page.isDisabled('[data-series-move="f:0:1"]')));
  await page.click('[data-series-move="f:0:1"]');
  check('↓ on the series swaps it with the sub-series', await val('f-series') === 'Elantris Saga' && await val('f-seriesIndex') === '1' && await val('f-subseries') === 'Cosmere' && await val('f-subseriesIndex') === '5');
  await page.click('[data-series-move="f:1:-1"]');
  check('↑ swaps it back', await val('f-series') === 'Cosmere' && await val('f-subseries') === 'Elantris Saga');
  await page.evaluate(() => closeModal?.());

  await page.evaluate(() => openMediaModal(1700000000101)); await page.waitForTimeout(200);
  check('movie form fills the third level', await val('m-subsubseries') === 'Tony');
  await page.fill('#m-subsubseries', 'Tony Stark'); await page.evaluate(() => saveMedia && document.querySelector('#mediaModal .btn-primary')?.click()); await page.waitForTimeout(300);
  check('movie saved with it', (await page.evaluate(() => mediaLibrary[0])).subsubseries === 'Tony Stark #1', JSON.stringify(await page.evaluate(() => mediaLibrary[0])));

  await page.evaluate(() => openGameModal(1700000000201)); await page.waitForTimeout(200);
  check('game form fills the third level', await val('g-subsubseries') === 'Act 1' && await val('g-subsubseriesIndex') === '1');
  await page.evaluate(() => closeGameModal?.());

  // merge fills a blank third level from the other entry
  const merged = await page.evaluate(() => mergeRecords('books', { id: 1, title: 'X', copies: [], series: 'S #1', subseries: 'T #1' },
    [{ id: 2, title: 'X', copies: [], subsubseries: 'U #1' }]));
  check('merging fills a blank sub-sub-series', merged.subsubseries === 'U #1', JSON.stringify(merged));
  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
