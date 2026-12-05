// "Where I own this" on the book form as pills (js/app/link-pills.js): a link
// entered becomes a pill and the box empties; tap a pill once to arm, again to
// remove the link; pasted share-sheet text, duplicates, bad input, app links,
// two links from one service, the Paste link button, and what is saved.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const BOOKS = [{ id: 1700000000001, title: 'Dungeon Crawler Carl', author: 'Matt Dinniman', copies: [{ format: 'audio' }],
  links: ['https://www.audible.com/pd/B0CDXWSS5D', 'https://read.amazon.com/kp/embed?asin=B0CDXWSS5D'] }];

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
  const pills = () => page.locator('#f-links-pills .link-pill').evaluateAll(ps => ps.map(p => p.querySelector('.genre-pill-text').textContent));
  const urls = () => page.evaluate(() => [..._linkPills.f]);
  const input = '#f-links-input';
  const msg = () => page.textContent('#f-links-msg');

  await page.evaluate(() => openEditModal(1700000000001));
  check('the form shows each saved link as a pill, named by its service', J(await pills()) === J(['Audible', 'Kindle']), J(await pills()));
  check('the box is empty, with no text area of links', await page.inputValue(input) === '' && await page.locator('textarea#f-links').count() === 0);

  // enter a link
  await page.fill(input, 'https://www.kobo.com/ww/en/ebook/dungeon-crawler-carl'); await page.press(input, 'Enter');
  check('Enter turns a link into a pill and empties the box', J(await pills()) === J(['Audible', 'Kindle', 'Kobo']) && await page.inputValue(input) === '', J(await pills()));
  check('…and says so', /Added Kobo/.test(await msg()), await msg());
  await page.fill(input, 'https://www.kobo.com/ww/en/ebook/dungeon-crawler-carl'); await page.press(input, 'Enter');
  check('the same link again adds nothing, and says it is already there', (await pills()).length === 3 && /already here/.test(await msg()) && await page.inputValue(input) === '');
  await page.fill(input, 'not a link at all'); await page.press(input, 'Enter');
  check('text that is not a link stays in the box, with a note', (await pills()).length === 3 && await page.inputValue(input) === 'not a link at all' && /not a usable link/.test(await msg()), await msg());
  await page.fill(input, '');

  // paste: a share sheet's prose, an app link
  await page.evaluate(() => linkPillPaste({ clipboardData: { getData: () => 'Listen to "Dungeon Crawler Carl" on Libro.fm: https://libro.fm/audiobooks/9781982148263' }, preventDefault() { window.__prevented = true; } }, 'f'));
  check('pasting share-sheet text files its link as a pill at once', (await pills()).includes('libro.fm') && await page.evaluate(() => window.__prevented === true), J(await pills()));
  await page.evaluate(() => { window.__prevented = false; linkPillPaste({ clipboardData: { getData: () => 'just some words' }, preventDefault() { window.__prevented = true; } }, 'f'); });
  check('pasted text with no link pastes normally', await page.evaluate(() => window.__prevented === false));
  await page.fill(input, 'youtube://watch?v=abc123'); await page.press(input, 'Enter');
  check('an app link is a pill marked as an app', (await pills()).includes('YouTube app') && await page.locator('#f-links-pills .link-pill-app').count() === 1, J(await pills()));

  // a service's short share address reads as the service
  const names = await page.evaluate(() => ['https://youtu.be/dQw4w9WgXcQ', 'https://music.youtube.com/watch?v=x', 'https://amzn.to/3abc', 'https://a.co/d/xyz', 'https://spotify.link/abc', 'https://www.youtube.com/watch?v=x']
    .map(u => linkServiceName(u)));
  check('short share addresses are named for the service (youtu.be → YouTube)', J(names) === J(['YouTube', 'YouTube', 'Amazon', 'Amazon', 'Spotify', 'YouTube']), J(names));
  await page.fill(input, 'https://youtu.be/dQw4w9WgXcQ'); await page.press(input, 'Enter');
  check('…and a youtu.be pill says YouTube (told apart from the app link by its tail)', (await pills()).some(p => /^YouTube · dQw4/.test(p)), J(await pills()));
  await page.locator('#f-links-pills .link-pill').filter({ hasText: /YouTube · dQw4/ }).click();
  await page.locator('#f-links-pills .link-pill').filter({ hasText: /YouTube · dQw4/ }).click();

  // two from one service
  await page.fill(input, 'https://www.audible.com/pd/B0OTHER123'); await page.press(input, 'Enter');
  const audibles = (await pills()).filter(p => p.startsWith('Audible'));
  check('two links from one service are told apart', audibles.length === 2 && audibles[0] !== audibles[1] && audibles.every(a => / · /.test(a)), J(audibles));

  // the Paste link button
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText: async () => 'https://www.goodreads.com/book/show/58613494' } }));
  await page.evaluate(() => pasteLink('f')); await page.waitForTimeout(100);
  check('the Paste link button adds a pill too', (await pills()).includes('Goodreads'), J(await pills()));

  // arm and remove
  const pill = name => page.locator('#f-links-pills .link-pill', { hasText: name });
  const before = (await pills()).length;
  await pill('Kobo').click();
  check('one tap arms a pill (shows ×), and removes nothing', await pill('Kobo').evaluate(p => p.classList.contains('armed') && getComputedStyle(p.querySelector('.genre-pill-x')).display !== 'none') && (await pills()).length === before);
  await pill('Goodreads').click();
  check('tapping another pill moves the arming', !(await pill('Kobo').evaluate(p => p.classList.contains('armed'))) && await pill('Goodreads').evaluate(p => p.classList.contains('armed')));
  await page.click('#f-links-group, #modalTitle').catch(() => page.click('#modalTitle'));
  check('tapping elsewhere disarms', await page.locator('#f-links-pills .armed').count() === 0);
  await pill('Kobo').click(); await pill('Kobo').click();
  check('a second tap on the same pill removes it', !(await pills()).includes('Kobo') && (await pills()).length === before - 1, J(await pills()));
  check('…and the link itself is gone', !(await urls()).some(u => u.includes('kobo.com')));

  // typed but not entered, then Save
  await page.fill(input, 'https://www.storytel.com/books/123');
  await page.click('button[onclick="saveBook()"]'); await page.waitForTimeout(250);
  const saved = (await page.evaluate(() => books[0].links));
  check('Save files a link still in the box', saved.includes('https://www.storytel.com/books/123'));
  check('the saved links are the pills, in order, without the removed one', !saved.some(u => u.includes('kobo.com')) &&
    saved[0].includes('audible.com') && saved.some(u => u.startsWith('youtube://')) && saved.some(u => u.includes('goodreads')), J(saved));
  check('the saved links still render as buttons', await page.evaluate(() => (renderLinkButtons(books[0].links).match(/<a /g) || []).length === books[0].links.length));

  // reopening, and a new book
  await page.evaluate(() => openEditModal(1700000000001));
  check('reopened: the same pills, nothing armed', (await pills()).length === saved.length && await page.locator('#f-links-pills .armed').count() === 0);
  await page.evaluate(() => closeModal()); await page.click('#addBtn'); await page.waitForSelector('#modal.open');
  check('a new book starts with no pills', (await pills()).length === 0 && await page.inputValue(input) === '');
  await page.fill('#f-title', 'Linkless'); await page.click('button[onclick="saveBook()"]'); await page.waitForTimeout(250);
  check('a book with no links stores none', !('links' in await page.evaluate(() => books.find(b => b.title === 'Linkless'))));

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
