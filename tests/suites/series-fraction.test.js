// A series number with no leading zero (".5", a novella between books) stays
// a number. It used to be saved as "Name #.5", which did not split back, so
// the book moved to a new series named "The Broken Empire #.5". Books, the
// sub-series levels, Movies & TV and Games; and older saves heal on read.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const bk = (n, title, extra = {}) => ({ id: 1700000000000 + n, title, author: 'Mark Lawrence', status: 'want', copies: [{ id: 'c', format: 'ebook' }], ...extra });
const BOOKS = [
  bk(1, 'Prince of Thorns', { series: 'The Broken Empire #1' }),
  bk(2, 'The Secret', { series: 'The Broken Empire' }),
  bk(3, 'Old save', { series: 'The Broken Empire #.5' }),   // what the bug stored
];
const MEDIA = [{ id: 1700000000101, title: 'Short', type: 'movie', status: 'want', series: 'Saga #1', copies: [{ format: 'bluray' }] }];
const GAMES = [{ id: 1700000000201, title: 'DLC', status: 'want', series: 'Quest #1', copies: [{ id: 'b', platform: 'pc', store: 'steam' }] }];

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route(/openlibrary\.org|themoviedb|googleapis/, r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => d.accept());
  await page.addInitScript(([b, m, g]) => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify(b)); localStorage.setItem('mediaLibrary', JSON.stringify(m));
    localStorage.setItem('videoGames', JSON.stringify(g)); localStorage.setItem('bookWishlist', '[]');
  }, [BOOKS, MEDIA, GAMES]);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(700);
  const val = id => page.inputValue('#' + id);
  const book = n => page.evaluate(i => books.find(b => b.id === i), 1700000000000 + n);
  const type = async (id, text) => { await page.fill('#' + id, ''); await page.locator('#' + id).pressSequentially(text); };

  // ── 1. Helpers ──────────────────────────────────────────────────────
  const h = await page.evaluate(() => ({
    split: ['X #.5', 'X #0.5', 'X 1.5', 'X #.5-2'].map(s => splitSeries(s)),
    join: ['.5', '0.5', '1.5', '#2', '1 - 3', 'abc', '', '  '].map(n => joinSeries('X', n)),
    nums: seriesNumbers(splitSeries('X #.5').number),
  }));
  check('splitSeries reads a number with no leading zero', J(h.split) === J([
    { name: 'X', number: '.5' }, { name: 'X', number: '0.5' }, { name: 'X', number: '1.5' }, { name: 'X', number: '.5-2' }]), J(h.split));
  check('joinSeries stores ".5" as 0.5, tidies "#2" and "1 - 3", and drops a non-number',
    J(h.join) === J(['X #0.5', 'X #0.5', 'X #1.5', 'X #2', 'X #1-3', 'X', 'X', 'X']), J(h.join));
  check('".5" counts as 0.5', J(h.nums) === J([0.5]), J(h.nums));

  // ── 2. The reported case: Edit book, type .5 into the series number ──
  await page.evaluate(() => openEditModal(1700000000002)); await page.waitForTimeout(200);
  await type('f-seriesIndex', '.5');
  await page.evaluate(() => saveBook()); await page.waitForTimeout(300);
  check('typing .5 keeps the series and saves #0.5', (await book(2)).series === 'The Broken Empire #0.5', J(await book(2)));
  await page.evaluate(() => openEditModal(1700000000002)); await page.waitForTimeout(200);
  check('reopened, the name and number are separate', await val('f-series') === 'The Broken Empire' && await val('f-seriesIndex') === '0.5',
    J([await val('f-series'), await val('f-seriesIndex')]));
  for (const n of ['0.5', '1.5']) {
    await type('f-seriesIndex', n); await page.evaluate(() => saveBook()); await page.waitForTimeout(300);
    check(`typing ${n} saves #${n}`, (await book(2)).series === `The Broken Empire #${n}`, J(await book(2)));
    await page.evaluate(() => openEditModal(1700000000002)); await page.waitForTimeout(200);
  }
  await type('f-subseries', 'Prequels'); await type('f-subseriesIndex', '.5');
  await type('f-subsubseries', 'Shorts'); await type('f-subsubseriesIndex', '.25');
  await page.evaluate(() => saveBook()); await page.waitForTimeout(300);
  const b2 = await book(2);
  check('sub-series and sub-sub-series numbers keep .5 too', b2.subseries === 'Prequels #0.5' && b2.subsubseries === 'Shorts #0.25', J(b2));

  // ── 3. One series, not two ─────────────────────────────────────────
  const dl = await page.evaluate(() => { populateDataLists(); return [...document.querySelectorAll('#dl-series option')].map(o => o.value); });
  check('the series suggestions hold one Broken Empire', dl.filter(v => /broken empire/i.test(v)).length === 1, J(dl));
  check('an old "#.5" save reads as The Broken Empire 0.5', J(await page.evaluate(() => splitSeries(books.find(b => b.id === 1700000000003).series))) === J({ name: 'The Broken Empire', number: '.5' }));

  // ── 4. The number fields are not autocorrected ─────────────────────
  const attrs = await page.evaluate(() => [...document.querySelectorAll('[id$="seriesIndex"]')].map(e => [e.id, e.getAttribute('autocomplete'), e.getAttribute('autocorrect'), e.getAttribute('spellcheck')]));
  check('every series number field has autocomplete, autocorrect and spellcheck off', attrs.length === 9 && attrs.every(a => a[1] === 'off' && a[2] === 'off' && a[3] === 'false'), J(attrs));
  await page.evaluate(() => closeModal?.());

  // ── 5. Movies & TV and Games ───────────────────────────────────────
  await page.evaluate(() => openMediaModal(1700000000101)); await page.waitForTimeout(200);
  await type('m-seriesIndex', '.5'); await page.evaluate(() => document.querySelector('#mediaModal .btn-primary')?.click()); await page.waitForTimeout(300);
  check('a movie saves .5 as #0.5', (await page.evaluate(() => mediaLibrary[0])).series === 'Saga #0.5', J(await page.evaluate(() => mediaLibrary[0])));
  await page.evaluate(() => openGameModal(1700000000201)); await page.waitForTimeout(200);
  await type('g-seriesIndex', '.5'); await page.evaluate(() => document.querySelector('#gameModal .btn-primary')?.click()); await page.waitForTimeout(300);
  check('a game saves .5 as #0.5', (await page.evaluate(() => videoGames[0])).series === 'Quest #0.5', J(await page.evaluate(() => videoGames[0])));

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
