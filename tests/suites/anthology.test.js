// Anthologies (core.js normalizeStories, js/app/anthology.js): a book that
// collects stories, each with its own author and series. The form's Stories
// section (add, paste a list, reorder, remove), the card and detail sheet,
// search, the Series view's list of a series's stories, the "Series stories in anthologies" line on
// a book of that series, and merging two anthologies.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const bk = (n, title, extra = {}) => ({ id: 1700000000000 + n, title, author: 'Brandon Sanderson', status: 'want', copies: [{ id: 'c', format: 'ebook' }], ...extra });
const BOOKS = [
  bk(1, 'The Way of Kings', { series: 'Stormlight Archive #1' }),
  bk(2, 'Words of Radiance', { series: 'Stormlight Archive #2' }),
  bk(3, 'Mistborn: The Final Empire', { series: 'Mistborn #1' }),
  bk(4, 'Unfettered', { author: 'Shawn Speakman', stories: [
    { title: 'Firstborn', author: 'Brandon Sanderson', series: 'Cosmere' },
    { title: 'Shadows for Silence', author: 'Patrick Rothfuss', series: 'Kingkiller #2.5' } ] }),
  bk(5, 'Unfettered II', { author: 'Shawn Speakman', stories: [
    { title: 'Firstborn', author: 'Brandon Sanderson', series: 'Cosmere' },
    { title: 'Defending Elysium', author: 'Patrick Rothfuss' } ] }),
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
  const rows = () => page.locator('#f-stories .story-row').evaluateAll(rs => rs.map(r =>
    [...r.querySelectorAll('input')].map(i => i.value)));

  // ── 1. The model ───────────────────────────────────────────────────
  const n = await page.evaluate(() => ({
    mixed: normalizeBook({ id: 1, title: 'X', stories: ['Plain', { title: ' Spaced  Out ', author: ' A ', series: 'S  #2' }, { title: '' }, null, 7] }).stories,
    none: normalizeBook({ id: 1, title: 'X', stories: [] }),
    bad: normalizeBook({ id: 1, title: 'X', stories: 'nope' }),
  }));
  check('stories are tidied: titles kept, empties dropped, strings allowed',
    J(n.mixed) === J([{ title: 'Plain' }, { title: 'Spaced Out', author: 'A', series: 'S #2' }]), J(n.mixed));
  check('no stories stores no field', !('stories' in n.none) && !('stories' in n.bad));

  // ── 2. Cards, detail and search ────────────────────────────────────
  check('an anthology card says so', (await page.locator('#booksGrid .book-card', { hasText: 'Unfettered II' }).innerText()).includes('Anthology · 2 stories'));
  await page.fill('#searchInput', 'rothfuss'); await page.waitForTimeout(400);
  check('search finds an anthology by a story\'s author', J((await page.locator('#booksGrid .book-title').allInnerTexts()).sort()) === J(['Unfettered', 'Unfettered II']));
  await page.fill('#searchInput', 'kingkiller'); await page.waitForTimeout(400);
  check('…and by a story\'s series', J(await page.locator('#booksGrid .book-title').allInnerTexts()) === J(['Unfettered']));
  await page.fill('#searchInput', 'elysium'); await page.waitForTimeout(400);
  check('…and by a story\'s title', J(await page.locator('#booksGrid .book-title').allInnerTexts()) === J(['Unfettered II']));
  await page.fill('#searchInput', ''); await page.waitForTimeout(300);
  await page.evaluate(id => openDetail('books', id), B(4));
  const facts = await page.locator('#detailBody').innerText();
  check('the detail sheet lists each story with its author and series', /Firstborn/.test(facts) && /Brandon Sanderson/.test(facts) &&
    /Shadows for Silence/.test(facts) && /Patrick Rothfuss/.test(facts) && /Kingkiller #2\.5/.test(facts), facts);
  await page.evaluate(() => closeDetail());

  // ── 3. The form ────────────────────────────────────────────────────
  await page.evaluate(id => openEditModal(id), B(4));
  check('the form lists the stories in order', J(await rows()) === J([['Firstborn', 'Brandon Sanderson', 'Cosmere', ''], ['Shadows for Silence', 'Patrick Rothfuss', 'Kingkiller', '2.5']]), J(await rows()));
  check('the author box says it is for a story that is not the book\'s', /not Shawn Speakman/.test(await page.getAttribute('#f-stories .story-row input[data-field="author"]', 'placeholder')));
  await page.click('#f-stories-group button:has-text("Add a story")');
  await page.fill('#f-stories .story-row:nth-child(3) [data-field="title"]', 'The Eleventh Metal');
  await page.fill('#f-stories .story-row:nth-child(3) [data-field="name"]', 'mistborn');
  await page.fill('#f-stories .story-row:nth-child(3) [data-field="number"]', '0.5');
  await page.click('#f-stories-group button:has-text("Paste a list")');
  await page.fill('#f-stories-paste', 'Sixth of the Dusk | | Cosmere\nA Better Tomorrow\nThe Hope of Elantris | Brandon Sanderson | Elantris #1.5\n\n');
  await page.click('#f-stories-paste-go');
  check('a pasted list adds one story per line', (await rows()).length === 6 && J((await rows())[3]) === J(['Sixth of the Dusk', '', 'Cosmere', '']) &&
    J((await rows())[5]) === J(['The Hope of Elantris', 'Brandon Sanderson', 'Elantris', '1.5']), J(await rows()));
  // reorder and remove
  await page.locator('#f-stories .story-row').nth(2).locator('button[aria-label^="Move story"]').nth(0).click();
  await page.locator('#f-stories .story-row').nth(4).locator('button[aria-label^="Remove story"]').click();
  check('↑ moves a story, × removes one', J((await rows()).map(r => r[0])) === J(['Firstborn', 'The Eleventh Metal', 'Shadows for Silence', 'Sixth of the Dusk', 'The Hope of Elantris']), J((await rows()).map(r => r[0])));
  await page.click('button[onclick="saveBook()"]'); await page.waitForTimeout(250);
  const saved = (await rec(B(4))).stories;
  check('saved, in order, with the library\'s spelling of a series (mistborn → Mistborn)', J(saved.map(s => [s.title, s.series || ''])) === J([
    ['Firstborn', 'Cosmere'], ['The Eleventh Metal', 'Mistborn #0.5'], ['Shadows for Silence', 'Kingkiller #2.5'], ['Sixth of the Dusk', 'Cosmere'], ['The Hope of Elantris', 'Elantris #1.5']]), J(saved));
  check('a story with no author of its own keeps none', !('author' in saved[1]));

  // a new book can be an anthology too, and a plain one stores nothing
  await page.click('#addBtn'); await page.waitForSelector('#modal.open');
  check('a new book starts with no stories', (await rows()).length === 0);
  await page.fill('#f-title', 'Plain Book'); await page.click('button[onclick="saveBook()"]'); await page.waitForTimeout(250);
  check('a book with no stories stores no field', !('stories' in await page.evaluate(() => books.find(b => b.title === 'Plain Book'))));

  // ── 4. Series: the Series view and the book's "Series stories in anthologies" ──
  const html = await page.evaluate(() => seriesStoriesHtml(seriesKey('Cosmere')));
  check('the Series view lists a series\'s stories in anthologies, naming the anthology', /3 stories in anthologies/.test(html) && /Firstborn/.test(html) && /Sixth of the Dusk/.test(html) && /Unfettered/.test(html), html);
  await page.evaluate(id => openDetail('books', id), B(3));
  check('a book in a series shows the anthologies with its series\' stories', /Eleventh Metal/.test(await page.locator('#detailBody').innerText()), await page.locator('#detailBody').innerText());
  check('…under the label "Series stories in anthologies", not "Also in"', await page.evaluate(() =>
    [...document.querySelectorAll('#detailBody dt')].map(d => d.textContent).includes('Series stories in anthologies') &&
    ![...document.querySelectorAll('#detailBody dt')].some(d => d.textContent === 'Also in')));
  await page.click('#detailBody [data-detail="books:' + B(4) + '"]'); await page.waitForTimeout(250);
  check('…and tapping one opens that anthology', /Unfettered/.test(await page.locator('#detailBody .detail-title, #detailBody h2, #detailBody').first().innerText()));
  await page.evaluate(() => closeDetail());
  check('a story does not fill a series\'s gaps', await page.evaluate(() => !seriesGaps().some(g => /Kingkiller|Cosmere/.test(g.name || '')) ));

  // ── 5. Merging two anthologies ─────────────────────────────────────
  await page.evaluate(() => { startBulk('books', [1700000000004, 1700000000005]); });
  await page.click('#bulkMergeBtn'); await page.waitForTimeout(150);
  await page.locator('.merge-choice label').filter({ hasText: /^\s*Unfettered\s*$/ }).click();
  await page.click('#dupesBody .detail-actions button:has-text("Merge")'); await page.waitForTimeout(300);
  const merged = await page.evaluate(() => books.find(b => b.title === 'Unfettered'));
  check('merged anthologies keep every story once', merged.stories.length === 6 && merged.stories.filter(s => s.title === 'Firstborn').length === 1 &&
    merged.stories.some(s => s.title === 'Defending Elysium'), J(merged.stories.map(s => s.title)));

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
