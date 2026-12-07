// "What to read next" with box sets (next-reads.js volumes): an omnibus whose
// stories are marked whole books is read as those books — each its own place
// in its series, its own read mark — and not as one unread book. An anthology
// of short stories is still one book.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const bk = (n, title, extra = {}) => ({ id: 1700000000000 + n, title, author: 'James S. A. Corey', status: 'want', copies: [{ id: 'c', format: 'audio' }], ...extra });
const BOOKS = [
  bk(1, 'Leviathan Wakes', { series: 'The Expanse #1', status: 'read', finished: '2026-09', rating: 5 }),
  bk(2, 'The Expanse Omnibus', { stories: [
    { title: 'Caliban’s War', series: 'The Expanse #2', book: true },
    { title: 'Abaddon’s Gate', series: 'The Expanse #3', book: true },
    { title: 'The Butcher of Anderson Station', series: 'The Expanse #0.5' } ] }),
  bk(3, 'Unfettered', { author: 'Shawn Speakman', stories: [{ title: 'Firstborn', author: 'Brandon Sanderson' }] }),
];

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route(/openlibrary\.org/, r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(b => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify(b));
    for (const k of ['mediaLibrary', 'videoGames', 'bookWishlist']) localStorage.setItem(k, '[]');
    localStorage.setItem('activeTab', 'books'); localStorage.setItem('viewMode', 'card');
  }, BOOKS);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(800);
  const rows = () => page.locator('#nextBody .next-item').evaluateAll(els => els.map(e =>
    [e.querySelector('.missing-name').textContent, e.querySelector('.next-reason').textContent, e.querySelector('.next-author').textContent]));
  const titles = async () => (await rows()).map(r => r[0]);
  const sort = async label => { await page.click(`#nextBody .pill:text-is("${label}")`); await page.waitForTimeout(150); };
  const mutate = fn => page.evaluate(fn).then(() => page.evaluate(() => { save(); renderPage(); paintNextReadsIfOpen(); })).then(() => page.waitForTimeout(150));

  await page.click('#booksMissing .next-btn'); await page.waitForTimeout(200);
  check('the count is of books, not of box sets', /From your 3 unread books/.test(await page.locator('#nextBody .dupes-intro').textContent()));
  check('a box set is read as its whole books; a short story and the box set itself are not listed',
    J((await titles()).sort()) === J(['Abaddon’s Gate', 'Caliban’s War', 'Unfettered']), J(await titles()));
  check('each says which box set it is in', (await rows()).find(r => r[0] === 'Caliban’s War')[2].includes('in The Expanse Omnibus'), J(await rows()));
  check('an anthology of short stories is still one book', (await titles()).includes('Unfettered'));

  await sort('Next in series');
  check('#2 continues the series; #3 waits while #2 is unread', J(await titles()) === J(['Caliban’s War']) &&
    /Next in The Expanse — you read #1/.test((await rows())[0][1]), J(await rows()));

  await mutate(() => { books.find(b => b.title === 'The Expanse Omnibus').stories[0].read = true; });
  check('marking #2 read moves the series on to #3, naming it as the book read', J(await titles()) === J(['Abaddon’s Gate']) &&
    /you read #2/.test((await rows())[0][1]), J(await rows()));
  await sort('For you');
  check('a read story counts as a recent read: the box set leaves the unread list for it', !(await titles()).includes('Caliban’s War'));

  await page.locator('#nextBody .next-item', { hasText: 'Abaddon’s Gate' }).click(); await page.waitForTimeout(250);
  check('tapping a book opens its box set', /The Expanse Omnibus/.test(await page.locator('#detailTitle').innerText()));
  await page.evaluate(() => closeDetail());

  await mutate(() => { books.find(b => b.title === 'The Expanse Omnibus').status = 'read'; });
  check('a box set marked Read leaves nothing of it to read', J(await titles()) === J(['Unfettered']), J(await titles()));

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
