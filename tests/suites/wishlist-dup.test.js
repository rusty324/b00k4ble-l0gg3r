// The wishlist form's duplicate check: a book already in the library — or
// inside a box set there — or already on the wishlist is flagged before it is
// added (modals.js locateDup). Save stops once, as on the other forms.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const bk = (n, title, extra = {}) => ({ id: 1700000000000 + n, title, author: 'Frank Herbert', status: 'want', copies: [{ id: 'c', format: 'ebook' }], ...extra });
const BOOKS = [
  bk(1, 'Dune'),
  bk(2, 'The Expanse Omnibus', { author: 'James S. A. Corey', stories: [{ title: 'Leviathan Falls', series: 'The Expanse #9', book: true }] }),
];
const WISH = [{ id: 1700000000050, type: 'book', title: 'Hyperion', creator: 'Dan Simmons' }];

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route(/openlibrary\.org/, r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(([b, w]) => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify(b)); localStorage.setItem('bookWishlist', JSON.stringify(w));
    localStorage.setItem('mediaLibrary', '[]'); localStorage.setItem('videoGames', '[]');
    localStorage.setItem('activeTab', 'wishlist');
  }, [BOOKS, WISH]);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(800);
  await page.evaluate(() => openWishlistModal(null));
  const note = page.locator('#wl-dup');
  const type = async t => { await page.evaluate(t => { setRadio('wl-type', t); document.querySelector(`input[name="wl-type"][value="${t}"]`).dispatchEvent(new Event('change')); }, t); await page.waitForTimeout(350); };
  const txt = async () => (await note.isVisible()) ? (await note.innerText()).replace(/\s+/g, ' ') : '';

  check('a new wishlist form shows no warning', !(await note.isVisible()));
  await page.fill('#wl-title', 'dune'); await page.waitForTimeout(400);
  check('a book already in the library is flagged', /Already in your library: “Dune” by Frank Herbert/.test(await txt()), await txt());
  await page.fill('#wl-author', 'Someone Else'); await page.waitForTimeout(400);
  check('…but not by a different author', await txt() === '');
  await page.fill('#wl-author', ''); await page.waitForTimeout(400);
  await type('movie');
  check('…and a movie of that name is not a book', await txt() === '', await txt());
  await type('book');

  await page.fill('#wl-title', 'Leviathan Falls'); await page.waitForTimeout(400);
  check('a book inside a box set is flagged, naming the box set', /“Leviathan Falls” is in “The Expanse Omnibus” by James S. A. Corey/.test(await txt()), await txt());
  await page.fill('#wl-title', 'Hyperion'); await page.waitForTimeout(400);
  check('a book already on the wishlist is flagged as that', /Already on your wishlist: “Hyperion” by Dan Simmons/.test(await txt()), await txt());

  // Save stops once, then goes through
  await page.fill('#wl-title', 'Dune'); await page.waitForTimeout(400);
  await page.click('button[onclick="saveWishlistItem()"]'); await page.waitForTimeout(250);
  check('Save stops once to warn', (await page.evaluate(() => bookWishlist.length)) === 1 && /Tap Save again/.test(await txt()), await txt());
  await page.click('button[onclick="saveWishlistItem()"]'); await page.waitForTimeout(250);
  check('…and the second Save adds it anyway', (await page.evaluate(() => bookWishlist.length)) === 2);

  // Open it: the library's book, or the wishlist's item
  await page.evaluate(() => openWishlistModal(null));
  check('a reopened form starts clean', !(await note.isVisible()));
  await page.fill('#wl-title', 'Dune'); await page.waitForTimeout(400);
  await page.click('#wl-dup button:has-text("Open it")'); await page.waitForTimeout(300);
  check('"Open it" on a library match opens that book', await page.locator('#modal.open').count() === 1 && (await page.inputValue('#f-title')) === 'Dune');
  await page.evaluate(() => closeModal());

  // editing an existing item never warns about itself
  await page.evaluate(id => openWishlistModal(id), 1700000000050); await page.waitForTimeout(400);
  check('editing a wishlist item does not flag it against itself', !(await note.isVisible()));

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
