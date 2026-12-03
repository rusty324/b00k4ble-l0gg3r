// Find duplicates → Merge for books (merge.js mergeRecords, kind 'books'):
// copies pooled with their own ISBN/ASIN/narrator, same copy kept once,
// status most advanced, rating highest, notes/genres pooled, blanks filled,
// and the title and author chosen where they were written differently.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const BOOKS = [
  { id: 1700000000001, title: 'The Hobbit', author: 'J.R.R. Tolkien', status: 'want', rating: 0, notes: 'Gift from Sam', genre: ['Fantasy'],
    copies: [{ id: 'p', format: 'physical', isbn: '9780547928227' }] },
  { id: 1700000000002, title: 'The Hobit', author: 'Tolkien, J. R. R.', status: 'read', rating: 4, notes: 'Reread 2020', genre: ['fantasy', 'Classic'],
    series: 'Middle-earth', copies: [{ id: 'p', format: 'physical', isbn: '9780547928227' }, { id: 'a', format: 'audio', asin: 'B0099SNDC0', narrator: 'Andy Serkis' }] },
  { id: 1700000000003, title: 'Emma', author: 'Jane Austen', status: 'want', copies: [{ id: 'e', format: 'ebook' }] },
];

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route(/openlibrary\.org/, r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(b => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    for (const k of ['mediaLibrary', 'videoGames', 'bookWishlist']) localStorage.setItem(k, '[]');
    localStorage.setItem('myLibrary', JSON.stringify(b)); localStorage.setItem('activeTab', 'books'); localStorage.setItem('viewMode', 'card');
    localStorage.setItem('dupMinScore', '60');
  }, BOOKS);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(800);

  await page.evaluate(() => openDuplicates()); await page.waitForTimeout(150);
  const grp = page.locator('#dupesBody .dup-group', { hasText: 'Hobbit' });
  check('a book group has a Merge button', await grp.locator('button', { hasText: 'Merge into one title' }).count() === 1);
  await grp.locator('button', { hasText: 'Merge into one title' }).click(); await page.waitForTimeout(150);
  const body = await page.locator('#dupesBody').textContent();
  check('the dialog says what wins where they disagree', /Status:.*Want to read vs Read.*→.*Read/s.test(body) && /Rating:.*4★/s.test(body), body);
  const titles = await page.locator('input[name="merge-title"]').evaluateAll(es => es.map(e => [e.value, e.checked]));
  check('both spellings of the title are offered, the survivor\'s ticked', titles.length === 2 && titles.filter(t => t[1]).length === 1, J(titles));
  check('both ways of writing the author are offered', await page.locator('input[name="merge-author"]').count() === 2);
  await page.locator('.merge-choice label', { hasText: 'The Hobbit' }).click();
  await page.locator('.merge-choice label', { hasText: 'J.R.R. Tolkien' }).click();
  const looks = await page.locator('.merge-choice').first().locator('label').evaluateAll(ls => ls.map(l => {
    const c = getComputedStyle(l); return { text: l.textContent.trim(), bg: c.backgroundColor, w: c.fontWeight, up: c.textTransform };
  }));
  const on = looks.find(l => l.text === 'The Hobbit'), off = looks.find(l => l.text !== 'The Hobbit');
  check('the chosen title stays visibly selected; the other does not', on && off && on.bg !== off.bg && +on.w > +off.w, JSON.stringify(looks));
  check('the summary line names the chosen title', await page.textContent('#mergeKeepTitle') === 'The Hobbit');
  check('choices are shown as written, not in capitals', looks.every(l => l.up === 'none'));
  await page.click('#dupesBody .detail-actions button:has-text("Merge")'); await page.waitForTimeout(300);

  const after = await page.evaluate(() => books.map(b => ({ ...b, _searchStr: undefined })));
  const h = after.find(b => /Hob/.test(b.title));
  check('two books become one; the other is untouched', after.length === 2 && after.some(b => b.title === 'Emma'), J(after.map(b => b.title)));
  check('the chosen title and author are kept', h.title === 'The Hobbit' && h.author === 'J.R.R. Tolkien', J(h));
  check('copies pooled; the same print copy kept once; ISBN, ASIN and narrator stay on their copies',
    J(h.copies.map(c => [c.format, c.isbn || c.asin, c.narrator || ''])) === J([['physical', '9780547928227', ''], ['audio', 'B0099SNDC0', 'Andy Serkis']]), J(h.copies));
  check('status is the most advanced, rating the highest', h.status === 'read' && h.rating === 4, J([h.status, h.rating]));
  check('notes and genres are pooled, genres once regardless of capitals (the fuller entry\'s spelling)', /Gift from Sam/.test(h.notes) && /Reread 2020/.test(h.notes) &&
    J(h.genre) === J(['fantasy', 'Classic']), J([h.notes, h.genre]));
  check('a blank (series) is filled from the other entry', h.series === 'Middle-earth');
  check('the sheet comes back without the group', !/Hob/.test(await page.locator('#dupesBody').textContent()));
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('myLibrary')).length);
  check('the merge is saved', stored === 2);

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
