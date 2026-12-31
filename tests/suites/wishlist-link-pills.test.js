// The wishlist form's links as pills (js/app/link-pills.js, prefix 'wl'): the
// field is "Links" (where to read about it or buy it), not "Where I own this";
// a link entered becomes a pill and the box empties; tap twice to remove;
// saved links are the pills; reopening shows them; the card still links out.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const WISH = [{ id: 1700000000001, type: 'book', title: 'Piranesi', creator: 'Susanna Clarke',
  links: ['https://www.goodreads.com/book/show/50202953-piranesi'] }];

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route(/openlibrary\.org/, r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(w => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('bookWishlist', JSON.stringify(w));
    for (const k of ['myLibrary', 'mediaLibrary', 'videoGames']) localStorage.setItem(k, '[]');
    localStorage.setItem('activeTab', 'wishlist');
  }, WISH);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(700);
  const pills = () => page.locator('#wl-links-pills .link-pill').evaluateAll(ps => ps.map(p => p.querySelector('.genre-pill-text').textContent));
  const input = '#wl-links-input';

  const label = (await page.textContent('label[for="wl-links-input"]')).trim();
  check('the field is called Links, about reading up on or buying it', /^Links/.test(label) && /buy/.test(label) && !/own/i.test(label), label);
  check('no one-link-per-line text box is left', await page.locator('textarea#wl-links').count() === 0);

  await page.evaluate(() => openWishlistModal(1700000000001));
  check('editing shows the saved Goodreads link as a pill', J(await pills()) === J(['Goodreads']), J(await pills()));
  check('the box starts empty', await page.inputValue(input) === '');

  await page.fill(input, 'https://bookshop.org/p/books/piranesi-susanna-clarke/14590000'); await page.press(input, 'Enter');
  check('Enter turns a link into a pill and empties the box', (await pills()).length === 2 && await page.inputValue(input) === '', J(await pills()));
  check('…and says so', /Added/.test(await page.textContent('#wl-links-msg')));
  await page.fill(input, 'https://www.goodreads.com/book/show/50202953-piranesi'); await page.press(input, 'Enter');
  check('the same link again adds nothing', (await pills()).length === 2 && /already here/.test(await page.textContent('#wl-links-msg')));

  await page.evaluate(() => linkPillPaste({ clipboardData: { getData: () => 'Check out Piranesi: https://www.amazon.com/dp/1635575637' }, preventDefault() {} }, 'wl'));
  check('pasting share text files its link as a pill at once', (await pills()).includes('Amazon'), J(await pills()));

  const amazon = page.locator('#wl-links-pills .link-pill').filter({ hasText: 'Amazon' });
  await amazon.click();
  check('one tap arms the pill', await page.locator('#wl-links-pills .armed').count() === 1);
  await page.locator('#wl-links-pills .link-pill').filter({ hasText: 'Amazon' }).click();
  check('a second tap removes it', !(await pills()).includes('Amazon'), J(await pills()));

  // a link still typed when Save is pressed is kept
  await page.fill(input, 'https://www.youtube.com/watch?v=trailer1');
  await page.click('#wishlistModal button[onclick="saveWishlistItem()"]'); await page.waitForTimeout(250);
  const saved = await page.evaluate(() => bookWishlist.find(x => x.id === 1700000000001).links);
  check('saving stores the pills, plus the link left in the box, without the removed one',
    saved.length === 3 && saved[0].includes('goodreads') && saved.some(u => u.includes('bookshop.org')) &&
    saved.some(u => u.includes('youtube.com')) && !saved.some(u => u.includes('amazon')), J(saved));
  const cardLinks = await page.locator('#wishlistListWrap .book-row', { hasText: 'Piranesi' }).locator('a.link-btn').count();
  check('the wishlist row links out to each', cardLinks === 3, String(cardLinks));

  await page.evaluate(() => openWishlistModal(1700000000001));
  check('reopened: the same pills, nothing armed', (await pills()).length === 3 && await page.locator('#wl-links-pills .armed').count() === 0);
  await page.evaluate(() => { closeWishlistModal(); openWishlistModal(null); });
  check('a new item starts with no pills', (await pills()).length === 0 && await page.inputValue(input) === '');
  await page.fill('#wl-title', 'Linkless'); await page.click('#wishlistModal button[onclick="saveWishlistItem()"]'); await page.waitForTimeout(250);
  const ll = await page.evaluate(() => bookWishlist.find(x => x.title === 'Linkless'));
  check('an item with no links stores none', !!ll && !(ll.links || []).length, J(ll));

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
