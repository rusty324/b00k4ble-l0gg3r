// Missing books in reading orders (js/app/reading-orders.js): a row for a book
// not in the library, holding its place in a Chronological or Custom order.
// Stored on the order's first book as orderGaps { mode: [{ place, title }] }.
// Covers adding, typing its title, moving, saving, the series view, removing,
// renaming the order, deleting it, and a host book leaving the series.
const { launch, BASE, reporter, pickView } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
let nextId = 1700000000001;
const bk = (title, series, extra = {}) => ({ id: nextId++, title, author: 'Ann Writer', status: 'want', formats: ['ebook'], ...(series ? { series } : {}), ...extra });
const BOOKS = [
  bk('One', 'Verse #1', { year: '2001', status: 'read' }), bk('Two', 'Verse #2', { year: '2002' }), bk('Four', 'Verse #4', { year: '2004' }),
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
    localStorage.setItem('videoGames', '[]'); localStorage.setItem('bookWishlist', JSON.stringify([
      { id: 1700000000901, type: 'book', title: 'Three', creator: 'Ann Writer', notes: 'Verse book 3' },
      { id: 1700000000902, type: 'book', title: 'Unrelated', creator: 'Bo' },
      { id: 1700000000903, type: 'movie', title: 'A Film' }]));
    localStorage.setItem('activeTab', 'books'); localStorage.setItem('viewMode', 'card');
  }, BOOKS);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(700);
  const lib = () => page.evaluate(() => JSON.parse(localStorage.getItem('myLibrary')));
  const book = async t => (await lib()).find(b => b.id === ID[t]);

  await pickView(page, 'series'); await page.waitForTimeout(200);
  const block = page.locator('.series-block', { hasText: 'Verse' }).first();
  await block.locator('.series-chev').click(); await page.waitForTimeout(150);
  const titles = () => block.locator('.order-list .order-title').allInnerTexts();
  const save = () => page.locator('#orderModal').getByRole('button', { name: 'Save', exact: true }).click();
  const cardIds = () => page.locator('#orderList .sed-card').evaluateAll(cs => cs.map(c => c.dataset.id));

  await block.locator('.order-pick', { hasText: /^Custom$/ }).click(); await page.waitForTimeout(150);
  await block.locator('.order-arrange').click(); await page.waitForTimeout(150);
  const addGap = page.locator('#orderModal .order-add-gap');
  check('the arranger offers ＋ Add a missing book', await addGap.count() === 1);
  await addGap.click(); await page.waitForTimeout(100);
  const gapBox = page.locator('#orderList .sed-card.is-gap .order-gap-title');
  check('it joins at the end with its title box focused',
    J(await cardIds()) === J([String(ID.One), String(ID.Two), String(ID.Four), 'g:1']) &&
    await gapBox.evaluate(el => document.activeElement === el), J(await cardIds()));
  await gapBox.fill('Three');
  // Up once: between Two and Four.
  await page.locator('#orderList .sed-card.is-gap').getByRole('button', { name: /up$/ }).click(); await page.waitForTimeout(100);
  check('it moves like a book, keeping its typed title',
    J(await cardIds()) === J([String(ID.One), String(ID.Two), 'g:1', String(ID.Four)]) && await gapBox.inputValue() === 'Three', J(await cardIds()));
  // A second one, left untitled, typed to place 1.
  await addGap.click(); await page.waitForTimeout(100);
  await page.locator('#orderList .sed-card:last-child .order-num').click();
  await page.keyboard.type('1'); await page.keyboard.press('Enter'); await page.waitForTimeout(100);
  check('a missing book can be typed to a place', (await cardIds())[0] === 'g:2', J(await cardIds()));
  await save(); await page.waitForTimeout(300);

  check('the series view shows them in their places, by title or as Missing book',
    J(await titles()) === J(['Missing book', 'One', 'Two', 'Three', 'Four']), J(await titles()));
  const gapRows = block.locator('.order-row.is-gap');
  check('…as rows that are not links, marked Not in your library',
    await gapRows.count() === 2 && await gapRows.first().locator('button').count() === 0 && /Not in your library/.test(await gapRows.nth(1).innerText()));
  check('…and Next skips them: the first book still to read', /Two/.test(await block.locator('.order-row.is-next').innerText()));
  check('…numbered with the books', J(await block.locator('.order-list .order-n').allInnerTexts()) === J(['1', '2', '3', '4', '5']));
  const one = await book('One');
  check('stored on the order\'s first book, numbered with the books\' places',
    J(one.orderGaps) === J({ 'custom:Custom': [{ place: 1, title: '' }, { place: 4, title: 'Three' }] }) &&
    J(one.customOrders) === J({ Custom: 2 }) && !('orderGaps' in await book('Two')) && (await book('Four')).customOrders.Custom === 5, J(one));
  check('…and kept out of Recently updated, like places', await page.evaluate(() => READING_ORDER_FIELDS.includes('orderGaps')));

  // Reopen: they come back, editable; remove one; leaving with a title change asks.
  await block.locator('.order-arrange').click(); await page.waitForTimeout(150);
  check('reopening shows them in place', J(await cardIds()) === J(['g:1', String(ID.One), String(ID.Two), 'g:2', String(ID.Four)]), J(await cardIds()));
  await page.locator('#orderList .sed-card.is-gap').nth(1).locator('.order-gap-title').fill('Three: Part One');
  let asked = ''; page.removeAllListeners('dialog'); page.once('dialog', d => { asked = d.message(); d.dismiss(); });
  await page.locator('#orderModal').getByRole('button', { name: 'Cancel' }).click(); await page.waitForTimeout(100);
  check('a changed title counts as a change when leaving', /without saving/.test(asked) && await page.locator('#orderModal.open').count() === 1, asked);
  page.on('dialog', d => d.accept());
  await page.locator('#orderList .sed-card.is-gap').first().getByRole('button', { name: /Remove missing book/ }).click(); await page.waitForTimeout(100);
  // Two to the top, so the order's first book changes.
  await page.locator('#orderList .sed-card', { hasText: 'Two' }).getByRole('button', { name: /to the top/ }).click(); await page.waitForTimeout(100);
  await page.locator('#orderName').fill('Reread');
  await save(); await page.waitForTimeout(300);
  check('removed, retitled, renamed: the view follows', J(await titles()) === J(['Two', 'One', 'Three: Part One', 'Four']), J(await titles()));
  check('…the rows move to the new first book, under the new name',
    !('orderGaps' in await book('One')) && J((await book('Two')).orderGaps) === J({ 'custom:Reread': [{ place: 3, title: 'Three: Part One' }] }),
    J([(await book('One')).orderGaps, (await book('Two')).orderGaps]));

  // Chronological has its own.
  await block.locator('.order-pick', { hasText: 'Chronological' }).click(); await page.waitForTimeout(150);
  check('another order does not show them', !(await titles()).includes('Three: Part One'), J(await titles()));
  await block.locator('.order-arrange').click(); await page.waitForTimeout(150);
  await addGap.click(); await page.locator('#orderList .sed-card.is-gap .order-gap-title').fill('Prequel');
  await page.locator('#orderList .sed-card.is-gap').getByRole('button', { name: /to the top/ }).click();
  await save(); await page.waitForTimeout(300);
  check('Chronological keeps its own missing books, beside the custom order\'s',
    J(await titles()) === J(['Prequel', 'One', 'Two', 'Four']) &&
    J((await book('One')).orderGaps) === J({ chrono: [{ place: 1, title: 'Prequel' }] }) && 'custom:Reread' in (await book('Two')).orderGaps,
    J([await titles(), (await book('One')).orderGaps]));

  // The host leaves the series: its rows go to another book of it.
  await page.evaluate(id => {
    const i = books.findIndex(b => b.id === id), was = books[i];
    books[i] = normalizeBook({ ...was, series: '', chronoOrder: null, customOrders: null, orderGaps: null });
    handOverOrderGaps(books, was, id); save(); render();
  }, ID.One);
  await page.waitForTimeout(200);
  const kept = (await lib()).filter(b => b.series).map(b => b.orderGaps).filter(Boolean);
  check('a book leaving the series hands its missing books to another of it',
    !('orderGaps' in await book('One')) && kept.length === 1 && J(kept[0]) === J({ chrono: [{ place: 1, title: 'Prequel' }], 'custom:Reread': [{ place: 3, title: 'Three: Part One' }] }),
    J(kept));
  if (!await block.locator('.order-bar').count()) { await block.locator('.series-chev').click(); await page.waitForTimeout(150); }
  check('…so the order still shows them', J(await titles()) === J(['Prequel', 'Two', 'Four']), J(await titles()));

  // Deleting the order deletes its missing books.
  await block.locator('.order-pick', { hasText: 'Reread' }).click(); await page.waitForTimeout(150);
  await block.locator('.order-arrange').click(); await page.waitForTimeout(150);
  await page.click('#orderModal button:has-text("Delete order")'); await page.waitForTimeout(300);
  const left = (await lib()).filter(b => b.series).map(b => b.orderGaps).filter(Boolean);
  check('Delete order removes its missing books, and only those', J(left) === J([{ chrono: [{ place: 1, title: 'Prequel' }] }]), J(left));

  // A wishlist book as a missing book.
  await block.locator('.order-pick', { hasText: 'Chronological' }).click(); await page.waitForTimeout(150);
  await block.locator('.order-arrange').click(); await page.waitForTimeout(150);
  const wishSel = page.locator('#orderAddWish');
  const groups = await wishSel.evaluate(sel => [...sel.querySelectorAll('optgroup')].map(g => [g.label, [...g.children].map(o => o.textContent)]));
  check('＋ From your wishlist offers its books, those naming the series first, no films',
    J(groups) === J([['Naming this series', ['Three · Ann Writer']], ['The rest', ['Unrelated · Bo']]]), J(groups));
  await wishSel.selectOption({ label: 'Three · Ann Writer' }); await page.waitForTimeout(100);
  const wishCard = page.locator('#orderList .sed-card.is-gap').last();
  check('it joins as a missing book with the wishlist\'s title, not a box to type in',
    await wishCard.locator('.sed-title').innerText() === 'Three' && await wishCard.locator('input').count() === 0 &&
    /On your wishlist · Ann Writer/.test(await wishCard.innerText()) &&
    !(await wishSel.locator('option').allInnerTexts()).some(t => /^Three/.test(t)));
  await wishCard.getByRole('button', { name: /up$/ }).click(); await page.waitForTimeout(100);  // Prequel, Two, Three, Four
  await save(); await page.waitForTimeout(300);
  check('the view shows it On your wishlist', J(await titles()) === J(['Prequel', 'Two', 'Three', 'Four']) &&
    /On your wishlist/.test(await block.locator('.order-row.is-gap', { hasText: 'Three' }).innerText()), J(await titles()));
  const host = (await lib()).find(b => b.orderGaps);
  check('…stored with the wishlist item\'s id', J(host.orderGaps.chrono) === J([{ place: 1, title: 'Prequel' }, { place: 3, title: 'Three', wish: 1700000000901 }]), J(host.orderGaps));

  // Moving it into the library: the form offers the series, and the book takes the row's place.
  await page.evaluate(() => gotWishlistItem(1700000000901)); await page.waitForTimeout(300);
  check('adding it from the wishlist fills in the series it holds a place in', await page.inputValue('#f-series') === 'Verse');
  await page.fill('#f-seriesIndex', '3');
  await page.click('#modal button:has-text("Save book")'); await page.waitForTimeout(400);
  const all = await lib(), three = all.find(b => b.title === 'Three');
  check('the new book takes the missing book\'s place, and the row is gone',
    three && three.chronoOrder === 3 && J(all.find(b => b.orderGaps)?.orderGaps) === J({ chrono: [{ place: 1, title: 'Prequel' }] }) &&
    !(await page.evaluate(() => bookWishlist.some(w => w.id === 1700000000901))), J([three, all.map(b => b.orderGaps)]));
  if (!await block.locator('.order-bar').count()) { await block.locator('.series-chev').click(); await page.waitForTimeout(150); }
  check('…so the order reads the same, Three now a book', J(await titles()) === J(['Prequel', 'Two', 'Three', 'Four']) &&
    await block.locator('.order-row.is-gap').count() === 1, J(await titles()));

  // A wishlist book moved into another series: the row stays, as a plain missing book.
  await page.evaluate(() => {
    const h = books.find(b => b.orderGaps);
    const i = books.indexOf(h);
    books[i] = normalizeBook({ ...h, orderGaps: { chrono: [...h.orderGaps.chrono, { place: 9, title: 'Unrelated', wish: 1700000000902 }] } });
    const taken = placeWishedBook(1700000000902, { id: 1, series: 'Elsewhere #1' });
    window.__took = [taken, books[i].orderGaps.chrono[1]];
  });
  const took = await page.evaluate(() => window.__took);
  check('a wishlist book that went elsewhere leaves the row, untied', J(took) === J([0, { place: 9, title: 'Unrelated' }]), J(took));

  // The model.
  const m = await page.evaluate(() => [
    normalizeBook({ id: 1, title: 'A', series: 'S #1', orderGaps: { 'custom: x  y ': [{ place: '3', title: ' B ' }, { place: 1 }, { place: 0, title: 'no' }], chrono: 'x', bogus: [{ place: 1 }] } }).orderGaps,
    'orderGaps' in normalizeBook({ id: 2, title: 'B', orderGaps: { chrono: [{ place: 1, title: 'a' }] } })]);
  check('stored rows are tidied: known orders, positive places, by place; only in a series',
    J(m) === J([{ 'custom:x y': [{ place: 1, title: '' }, { place: 3, title: 'B' }] }, false]), J(m));

  check('no page errors', !errors.length, errors.join('; '));
  await browser.close();
  process.exit(finish() ? 1 : 0);
})().catch(crash);
