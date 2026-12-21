// A story added to an anthology starts in the book's own series (its
// sub-series when it has one), with no number: js/app/anthology.js
// parentStorySeries. Typing over it, or clearing it, wins; a pasted line that
// names a series keeps it, one that names none takes the book's.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const B = n => 1700000000000 + n;
const bk = (n, title, extra = {}) => ({ id: B(n), title, author: 'Brandon Sanderson', status: 'want', copies: [{ id: 'c', format: 'ebook' }], ...extra });
const BOOKS = [
  bk(1, 'Arcanum Unbounded', { series: 'Cosmere #9' }),
  bk(2, 'Horus Heresy Volume Four', { author: 'Various', series: 'Warhammer 40,000', subseries: 'The Horus Heresy' }),
  bk(3, 'Unfettered', { author: 'Shawn Speakman' }),
];

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route(/openlibrary\.org/, r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(b => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify(b)); localStorage.setItem('mediaLibrary', '[]');
    localStorage.setItem('videoGames', '[]'); localStorage.setItem('bookWishlist', '[]');
    localStorage.setItem('activeTab', 'books'); localStorage.setItem('viewMode', 'card');
  }, BOOKS);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(800);
  const rec = id => page.evaluate(id => books.find(b => b.id === id), id);
  const rows = () => page.locator('#f-stories .story-row').evaluateAll(rs => rs.map(r =>
    [...r.querySelectorAll('input')].map(i => i.value)));
  const add = () => page.click('#f-stories-group button:has-text("Add a story")');
  const row = n => `#f-stories .story-row:nth-child(${n})`;

  // ── 1. A book in a series: added stories start in it, unnumbered ───
  await page.evaluate(id => openEditModal(id), B(1));
  await add();
  check('an added story starts in the book\'s series, with no number', J((await rows())[0]) === J(['', '', 'Cosmere', '']), J(await rows()));
  await page.fill(row(1) + ' [data-field="title"]', 'The Emperor\'s Soul');
  await page.fill(row(1) + ' [data-field="number"]', '3.5');
  await add();
  await page.fill(row(2) + ' [data-field="title"]', 'Allomancer Jak');
  await page.fill(row(2) + ' [data-field="name"]', 'Mistborn');
  await add();
  await page.fill(row(3) + ' [data-field="title"]', 'A Standalone');
  await page.fill(row(3) + ' [data-field="name"]', '');
  await page.click('#f-stories-group button:has-text("Paste a list")');
  await page.fill('#f-stories-paste', 'Sixth of the Dusk\nThe Hope of Elantris | | Elantris #1.5\n');
  await page.click('#f-stories-paste-go');
  check('a pasted line with no series takes the book\'s; one with a series keeps it',
    J((await rows()).slice(3)) === J([['Sixth of the Dusk', '', 'Cosmere', ''], ['The Hope of Elantris', '', 'Elantris', '1.5']]), J(await rows()));
  await page.click('button[onclick="saveBook()"]'); await page.waitForTimeout(250);
  const saved = (await rec(B(1))).stories;
  check('saved: the default, a typed-over series, a cleared one, and the pasted ones', J(saved.map(s => s.series || '')) === J(
    ['Cosmere #3.5', 'Mistborn', '', 'Cosmere', 'Elantris #1.5']), J(saved));

  // ── 2. A sub-series wins over the series ────────────────────────────
  await page.evaluate(id => openEditModal(id), B(2));
  await add();
  check('a book with a sub-series gives its stories the sub-series', (await rows())[0][2] === 'The Horus Heresy', J(await rows()));
  await page.evaluate(() => closeModal()); await page.waitForTimeout(200);

  // ── 3. No series, no default; the form's current value counts ──────
  await page.evaluate(id => openEditModal(id), B(3));
  await add();
  check('a book with no series leaves an added story\'s series blank', (await rows())[0][2] === '', J(await rows()));
  await page.fill('#f-series', 'Unfettered');
  await add();
  check('a series typed into the form just now is the one a story takes', (await rows())[1][2] === 'Unfettered', J(await rows()));

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
