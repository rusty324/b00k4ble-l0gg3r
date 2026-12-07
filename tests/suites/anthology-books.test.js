// A box set or omnibus of whole novels (core.js normalizeStories `book`/`read`,
// findInAnthology; js/app/anthology.js): a story marked as a whole book fills
// its series (What am I missing?, the Series sheet), the add form warns when
// a title is already inside one, each story can be marked read, and merging
// keeps both marks. A story that is not a whole book still fills nothing.
const { launch, BASE, reporter, pickView } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const bk = (n, title, extra = {}) => ({ id: 1700000000000 + n, title, author: 'James S. A. Corey', status: 'want', copies: [{ id: 'c', format: 'audio' }], ...extra });
const BOOKS = [
  bk(1, 'Leviathan Wakes', { series: 'The Expanse #1' }),
  bk(2, 'Caliban’s War', { series: 'The Expanse #2' }),
  bk(3, 'The Expanse Omnibus', { stories: [
    { title: 'Abaddon’s Gate', series: 'The Expanse #3', book: true },
    { title: 'Cibola Burn', series: 'The Expanse #4' },
    { title: 'Nemesis Games', series: 'The Expanse #5', book: true },
    { title: 'Leviathan Falls', series: 'The Expanse #9', book: true, read: true } ] }),
  bk(4, 'Unfettered', { author: 'Shawn Speakman', stories: [{ title: 'Firstborn', author: 'Brandon Sanderson' }] }),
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
  const B = n => 1700000000000 + n;
  const rec = id => page.evaluate(id => books.find(b => b.id === id), id);

  // ── 1. The model ───────────────────────────────────────────────────
  const n = await page.evaluate(() => normalizeBook({ id: 1, title: 'X', stories: [
    { title: 'A', book: true, read: true }, { title: 'B', book: 'yes', read: 1 }, { title: 'C', book: false }] }).stories);
  check('book and read are kept only when true', J(n) === J([{ title: 'A', book: true, read: true }, { title: 'B' }, { title: 'C' }]), J(n));

  // ── 2. Series gaps ─────────────────────────────────────────────────
  const gaps = () => page.evaluate(() => { const s = seriesStatus().find(x => x.name === 'The Expanse'); return { have: s.have, missing: s.missing }; });
  const g1 = await gaps();
  check('a whole book in an omnibus counts as owned (#3, #5, #9), one that is not does not (#4)',
    J(g1.have) === J([1, 2, 3, 5, 9]) && J(g1.missing) === J([4, 6, 7, 8]), J(g1));

  await pickView(page, 'series'); await page.waitForTimeout(300);
  await page.evaluate(() => openSeriesSheet(seriesKey('The Expanse')));
  const sheet = await page.locator('#seriesBody').innerText();
  check('the series sheet lists a whole book from an omnibus, naming the omnibus', /Abaddon’s Gate[\s\S]*In The Expanse Omnibus/.test(sheet) && /Leviathan Falls[\s\S]*In The Expanse Omnibus · Read/.test(sheet), J(sheet));
  check('…and shows #4 as a gap, not #3', /#4\s*Not in your library/.test(sheet) && !/#3\s*Not in your library/.test(sheet), sheet);
  await page.evaluate(() => closeSeriesSheet());
  await pickView(page, 'card'); await page.waitForTimeout(300);

  // ── 3. The form: both ticks, saved ─────────────────────────────────
  await page.evaluate(id => openEditModal(id), B(3));
  const ticks = () => page.locator('#f-stories .story-row').evaluateAll(rs => rs.map(r => [...r.querySelectorAll('.story-flags button')].map(c => c.classList.contains('active'))));
  check('the form shows each story\'s ticks', J(await ticks()) === J([[true, false], [false, false], [true, false], [true, true]]), J(await ticks()));
  await page.locator('#f-stories .story-row').nth(1).locator('button[data-field="book"]').click();
  await page.locator('#f-stories .story-row').nth(1).locator('button[data-field="read"]').click();
  await page.click('button[onclick="saveBook()"]'); await page.waitForTimeout(250);
  const saved = (await rec(B(3))).stories;
  check('saving keeps the ticks', saved[1].book === true && saved[1].read === true && saved[0].read === undefined, J(saved));
  const g2 = await gaps();
  check('ticking #4 as a whole book closes that gap', J(g2.missing) === J([6, 7, 8]), J(g2));

  // ── 4. Marking a story read from its detail sheet ──────────────────
  await page.evaluate(id => openDetail('books', id), B(3));
  check('the detail sheet shows each story with a read switch', (await page.locator('#detailBody .story-read').count()) === 4 &&
    (await page.locator('#detailBody .story-read.on').count()) === 2);
  await page.locator('#detailBody .story-read').nth(0).click(); await page.waitForTimeout(200);
  check('tapping it marks the story read and the sheet stays open', (await rec(B(3))).stories[0].read === true &&
    (await page.locator('#detailBody .story-read.on').count()) === 3 && await page.locator('#detailModal.open').count() === 1);
  await page.locator('#detailBody .story-read').nth(0).click(); await page.waitForTimeout(200);
  check('tapping again clears it', (await rec(B(3))).stories[0].read === undefined);
  await page.evaluate(() => closeDetail());
  const card = await page.locator('#booksGrid .book-card', { hasText: 'The Expanse Omnibus' }).innerText();
  check('the card counts what is read', /Anthology · 4 stories · 2 read/.test(card), card);

  // ── 5. The add form warns when a title is inside a box set ─────────
  await page.click('#addBtn'); await page.waitForSelector('#modal.open');
  await page.fill('#f-title', 'Leviathan Falls'); await page.waitForTimeout(400);
  const note = page.locator('#f-dup');
  check('adding a title that is in an omnibus says so', await note.isVisible() && /“Leviathan Falls” is in .*The Expanse Omnibus/.test(await note.innerText()), await note.innerText());
  await page.fill('#f-author', 'Someone Else'); await page.waitForTimeout(400);
  check('…but not by a different author', !(await note.isVisible()));
  await page.fill('#f-author', 'James S. A. Corey'); await page.waitForTimeout(400);
  await page.click('button[onclick="saveBook()"]'); await page.waitForTimeout(250);
  check('Save stops once to warn', (await page.evaluate(() => books.length)) === 4 && /Tap Save again/.test(await note.innerText()));
  await page.fill('#f-title', 'Unfettered Lies'); await page.waitForTimeout(400);
  check('an unrelated title is not flagged', !(await note.isVisible()));
  await page.fill('#f-title', 'firstborn'); await page.fill('#f-author', ''); await page.waitForTimeout(400);
  check('a story of a many-handed anthology is found too, in any case', /Firstborn” is in .*Unfettered/.test(await note.innerText()), await note.innerText());
  await page.click('#f-dup button:has-text("Open it")'); await page.waitForTimeout(300);
  check('"Open it" opens the box set', (await page.inputValue('#f-title')) === 'Unfettered');
  await page.evaluate(() => closeModal());
  check('Find duplicates is untouched: a box set is not the same record as its book',
    await page.evaluate(() => findDuplicate('books', { title: 'Leviathan Falls', author: 'James S. A. Corey' }) === null));

  // ── 6. Merging keeps the marks ─────────────────────────────────────
  await page.evaluate(() => {
    books.push(normalizeBook({ id: 1700000000090, title: 'The Expanse Omnibus', author: 'James S. A. Corey', status: 'want',
      copies: [{ id: 'd', format: 'ebook' }], stories: [{ title: 'Cibola Burn', series: 'The Expanse #4', read: true }] }));
    startBulk('books', [1700000000003, 1700000000090]);
  });
  await page.click('#bulkMergeBtn'); await page.waitForTimeout(150);
  await page.click('#dupesBody .detail-actions button:has-text("Merge")'); await page.waitForTimeout(300);
  const merged = await page.evaluate(() => books.find(b => b.title === 'The Expanse Omnibus'));
  const cibola = merged.stories.filter(s => s.title === 'Cibola Burn');
  check('merging box sets keeps each story once, with its read and whole-book marks from either copy',
    merged.stories.length === 4 && cibola.length === 1 && cibola[0].read === true && cibola[0].book === true, J(merged.stories));

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
