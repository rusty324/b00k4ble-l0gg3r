// Named custom reading orders (js/app/reading-orders.js): a series can have
// any number of custom orders, each with a name, stored on each book (and
// story) as customOrders { name: place }. A place from before names
// (customOrder) is the order "Custom" until the arranger next writes it.
// Covers ＋ New, renaming, name clashes, deleting, and the remembered choice.
const { launch, BASE, reporter, pickView } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
let nextId = 1700000000001;
const bk = (title, series, extra = {}) => ({ id: nextId++, title, author: 'Ann Writer', status: 'want', formats: ['ebook'], ...(series ? { series } : {}), ...extra });
const BOOKS = [
  // An order arranged before names: Three, One, Two.
  bk('One', 'Verse #1', { year: '2001', customOrder: 2 }), bk('Two', 'Verse #2', { year: '2002', customOrder: 3 }),
  bk('Three', 'Verse #3', { year: '2003', customOrder: 1 }),
  bk('Tales', '', { author: 'Various', stories: [{ title: 'Interlude', series: 'Verse #1.5' }] }),
];
const ID = Object.fromEntries(BOOKS.map(b => [b.title, b.id]));

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route('**/openlibrary.org/**', r => r.abort());
  await ctx.route('**/googleapis.com/**', r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => d.accept());
  await page.addInitScript(b => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify(b)); localStorage.setItem('mediaLibrary', '[]');
    localStorage.setItem('videoGames', '[]'); localStorage.setItem('bookWishlist', '[]');
    localStorage.setItem('activeTab', 'books'); localStorage.setItem('viewMode', 'card');
  }, BOOKS);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(700);
  const lib = () => page.evaluate(() => JSON.parse(localStorage.getItem('myLibrary')));
  const book = async t => (await lib()).find(b => b.id === ID[t]);

  await pickView(page, 'series'); await page.waitForTimeout(200);
  const block = page.locator('.series-block', { hasText: 'Verse' }).first();
  await block.locator('.series-chev').click(); await page.waitForTimeout(150);
  const picks = () => block.locator('.order-pick').allInnerTexts();
  const titles = () => block.locator('.order-list .order-title').allInnerTexts();
  const cards = () => page.locator('#orderList .sed-title').allInnerTexts();
  const save = () => page.locator('#orderModal').getByRole('button', { name: 'Save', exact: true }).click();

  await block.locator('.order-pick', { hasText: 'Custom' }).click(); await page.waitForTimeout(150);
  check('an order from before names shows as Custom, in its order', J(await picks()) === J(['Series', 'Publication', 'Chronological', 'Custom', '＋ New']) &&
    J(await titles()) === J(['Three', 'One', 'Two']), J([await picks(), await titles()]));

  // ＋ New: a second order, named.
  await block.locator('.order-new').click(); await page.waitForTimeout(150);
  const name = page.locator('#orderName');
  check('＋ New opens the arranger for a new order, its name offered and selected',
    /New custom order/.test(await page.locator('#orderTitle').innerText()) && await name.inputValue() === 'Custom 2' &&
    await name.evaluate(el => document.activeElement === el && el.selectionEnd - el.selectionStart === el.value.length));
  check('…starting from publication order', J(await cards()) === J(['One', 'Two', 'Three']), J(await cards()));
  await name.fill('Newbie path');
  await page.locator('#orderList .sed-card', { hasText: 'Two' }).getByRole('button', { name: /to the top/ }).click();
  await save(); await page.waitForTimeout(300);
  check('saving adds it to the picker, chosen, in its order',
    J(await picks()) === J(['Series', 'Publication', 'Chronological', 'Custom', 'Newbie path', '＋ New']) &&
    await block.locator('.order-pick[aria-pressed="true"]').innerText() === 'Newbie path' && J(await titles()) === J(['Two', 'One', 'Three']),
    J([await picks(), await titles()]));
  const one = await book('One');
  check('each book keeps both places by name; the old field moves into customOrders',
    J(one.customOrders) === J({ Custom: 2, 'Newbie path': 2 }) && !('customOrder' in one), J(one));
  await block.locator('.order-pick', { hasText: /^Custom$/ }).click(); await page.waitForTimeout(150);
  check('…and Custom is still its own order', J(await titles()) === J(['Three', 'One', 'Two']), J(await titles()));

  // Rename, with a story in the order.
  await block.locator('.order-pick', { hasText: 'Newbie path' }).click(); await page.waitForTimeout(150);
  await block.locator('.order-arrange').click(); await page.waitForTimeout(150);
  check('an existing order\'s arranger shows its name', await name.inputValue() === 'Newbie path');
  await page.locator('#orderStories').getByRole('button', { name: /Add Interlude/ }).click();
  await name.fill('  custom ');
  await save(); await page.waitForTimeout(150);
  check('a name another order has is refused, and nothing is saved',
    /already has an order called/.test(await page.locator('#orderNameError').innerText()) && await page.locator('#orderModal.open').count() === 1 &&
    !('customOrders' in (await book('Tales')).stories[0]));
  await name.fill(''); await save(); await page.waitForTimeout(150);
  check('an empty name is refused', /Give this order a name/.test(await page.locator('#orderNameError').innerText()) && await page.locator('#orderModal.open').count() === 1);
  await name.fill('Reread'); await save(); await page.waitForTimeout(300);
  check('renaming renames it in the picker and keeps it chosen',
    J(await picks()) === J(['Series', 'Publication', 'Chronological', 'Custom', 'Reread', '＋ New']) &&
    await block.locator('.order-pick[aria-pressed="true"]').innerText() === 'Reread' && J(await titles()) === J(['Two', 'One', 'Three', 'Interlude']), J([await picks(), await titles()]));
  check('…on every book and the story, the old name gone',
    J((await book('Two')).customOrders) === J({ Custom: 3, Reread: 1 }) && J((await book('Tales')).stories[0].customOrders) === J({ Reread: 4 }),
    J([(await book('Two')).customOrders, (await book('Tales')).stories[0]]));

  // Only the name changed: leaving asks.
  await block.locator('.order-arrange').click(); await page.waitForTimeout(150);
  await name.fill('Something else');
  let asked = ''; page.removeAllListeners('dialog'); page.once('dialog', d => { asked = d.message(); d.dismiss(); });
  await page.keyboard.press('Escape'); await page.waitForTimeout(150);
  check('a changed name counts as a change when leaving', /without saving/.test(asked) && await page.locator('#orderModal.open').count() === 1, asked);
  page.on('dialog', d => d.accept());
  await page.keyboard.press('Escape'); await page.waitForTimeout(150);

  // Another device renamed the chosen order away: the picker falls back.
  await page.evaluate(() => { const p = JSON.parse(localStorage.getItem('readingOrders')); p['verse'] = 'custom:Gone'; localStorage.setItem('readingOrders', JSON.stringify(p)); render(); });
  await page.waitForTimeout(150);
  if (!await block.locator('.order-bar').count()) { await block.locator('.series-chev').click(); await page.waitForTimeout(150); }
  check('a remembered order that no longer exists falls back to the first', await block.locator('.order-pick[aria-pressed="true"]').innerText() === 'Custom');

  // Delete.
  await block.locator('.order-pick', { hasText: 'Reread' }).click(); await page.waitForTimeout(150);
  await block.locator('.order-arrange').click(); await page.waitForTimeout(150);
  await page.click('#orderModal button:has-text("Delete order")'); await page.waitForTimeout(300);
  check('Delete order removes it from the picker and every book and story',
    J(await picks()) === J(['Series', 'Publication', 'Chronological', 'Custom', '＋ New']) &&
    J((await book('Two')).customOrders) === J({ Custom: 3 }) && !('customOrders' in (await book('Tales')).stories[0]), J(await picks()));

  // The model.
  const m = await page.evaluate(() => [
    normalizeBook({ id: 1, title: 'A', series: 'S #1', customOrders: { ' b  x ': '2', a: 1, c: 0, '': 3 } }).customOrders,
    'customOrders' in normalizeBook({ id: 2, title: 'B', customOrders: { a: 1 } }),
    normalizeStories([{ title: 'C', series: 'S', customOrders: { z: 1, y: 2 } }])[0].customOrders]);
  check('stored names are tidied and sorted, places positive, and only in a series',
    J(m) === J([{ a: 1, 'b x': 2 }, false, { y: 2, z: 1 }]), J(m));

  check('no page errors', !errors.length, errors.join('; '));
  await browser.close();
  process.exit(finish() ? 1 : 0);
})().catch(crash);
