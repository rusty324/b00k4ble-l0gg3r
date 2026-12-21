// The first story added to a book puts Anthology in its genres, as a pill the
// user can take off before saving: js/app/anthology.js tagAnthology. Once per
// opening of the form, never twice, in the library's own spelling, and not
// for a book that already had stories (a pill taken off then stays off).
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const B = n => 1700000000000 + n;
const bk = (n, title, extra = {}) => ({ id: B(n), title, author: 'Various', status: 'want', copies: [{ id: 'c', format: 'ebook' }], ...extra });
const BOOKS = [
  bk(1, 'Unfettered', { genre: ['Fantasy'] }),
  bk(2, 'Legends', { genre: ['Fantasy'], stories: [{ title: 'The Hedge Knight', author: 'George R. R. Martin' }] }),
  bk(3, 'Old Collection', { genre: ['anthology'] }),
  bk(4, 'Dangerous Women', { genre: ['Fantasy'] }),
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
  const pills = () => page.locator('#f-genre-pills .genre-pill').evaluateAll(ps => ps.map(p => p.dataset.val));
  const add = () => page.click('#f-stories-group button:has-text("Add a story")');
  const row = n => `#f-stories .story-row:nth-child(${n})`;
  const save = async () => { await page.click('button[onclick="saveBook()"]'); await page.waitForTimeout(250); };

  // ── 1. A book with no stories: the first one adds the pill, once ────
  await page.evaluate(id => openEditModal(id), B(1));
  check('no Anthology pill before any story', J(await pills()) === J(['Fantasy']), J(await pills()));
  await add();
  await page.fill(row(1) + ' [data-field="title"]', 'Imaginary Friends');
  check('adding a story adds the Anthology pill, in the library\'s spelling', J(await pills()) === J(['Fantasy', 'anthology']), J(await pills()));
  await add();
  await page.fill(row(2) + ' [data-field="title"]', 'The Unfettered Knight');
  check('a second story does not add it twice', J(await pills()) === J(['Fantasy', 'anthology']), J(await pills()));
  await save();
  check('saved with Anthology in its genres', J((await rec(B(1))).genre) === J(['Fantasy', 'anthology']), J((await rec(B(1))).genre));

  // ── 2. Taken off, it stays off for the rest of that form ────────────
  await page.evaluate(id => openEditModal(id), B(4));
  await add();
  await page.fill(row(1) + ' [data-field="title"]', 'Some Desperado');
  const pill = '#f-genre-pills .genre-pill[data-val="anthology"]';
  await page.click(pill); await page.click(pill);
  check('the pill can be taken off', J(await pills()) === J(['Fantasy']), J(await pills()));
  await add();
  await page.fill(row(2) + ' [data-field="title"]', 'Neighbors');
  check('another story does not put it back', J(await pills()) === J(['Fantasy']), J(await pills()));
  await save();
  check('saved without it', J((await rec(B(4))).genre) === J(['Fantasy']), J((await rec(B(4))).genre));

  // ── 3. A book that already had stories is left alone ────────────────
  await page.evaluate(id => openEditModal(id), B(2));
  await add();
  await page.fill(row(2) + ' [data-field="title"]', 'Runner');
  check('a book that came in with stories does not get the pill', J(await pills()) === J(['Fantasy']), J(await pills()));
  await page.evaluate(() => closeModal()); await page.waitForTimeout(200);

  // ── 4. The library's spelling, and no duplicate ─────────────────────
  await page.evaluate(id => openEditModal(id), B(3));
  await add();
  check('a book that already has it (any case) keeps one', J(await pills()) === J(['anthology']), J(await pills()));
  await page.evaluate(() => closeModal()); await page.waitForTimeout(200);

  // ── 5. A new book, from a pasted contents list ──────────────────────
  await page.evaluate(() => openAddModal());
  await page.fill('#f-title', 'Fresh Anthology');
  await page.click('#f-stories-group button:has-text("Paste a list")');
  await page.fill('#f-stories-paste', 'One\nTwo\n');
  await page.click('#f-stories-paste-go');
  check('pasted stories add it too', J(await pills()) === J(['anthology']), J(await pills()));

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
