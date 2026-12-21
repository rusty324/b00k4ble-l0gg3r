// Moving a row of the reading-order arranger (js/app/reading-orders.js)
// straight to a place: tap its number and type the new one (Enter or leaving
// the box moves it, Escape leaves it), or the ⇈ ⇊ buttons for the top and
// bottom. Works for stories added to the order too, and on a phone.
const { launch, BASE, reporter, pickView } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
let nextId = 1700000000001;
const bk = (title, series, extra = {}) => ({ id: nextId++, title, author: 'Ann Writer', status: 'want', formats: ['ebook'], ...(series ? { series } : {}), ...extra });
const BOOKS = [
  bk('One', 'Verse #1', { year: '2001' }), bk('Two', 'Verse #2', { year: '2002' }),
  bk('Three', 'Verse #3', { year: '2003' }), bk('Four', 'Verse #4', { year: '2004' }),
  bk('Five', 'Verse #5', { year: '2005' }),
  bk('Tales', '', { author: 'Various', stories: [{ title: 'Interlude', series: 'Verse #2.5' }] }),
];
const ID = Object.fromEntries(BOOKS.map(b => [b.title, b.id]));
// For the phone: a list longer than the screen.
const LONG = [...BOOKS, ...[6, 7, 8, 9, 10, 11, 12].map(n => bk(`Later ${n}`, `Verse #${n}`, { year: String(2000 + n) }))];

async function open(browser, viewport, mobile, list = BOOKS) {
  const ctx = await browser.newContext({ viewport, ...(mobile ? { isMobile: true, hasTouch: true } : {}) });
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
  }, list);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(700);
  return { ctx, page, errors };
}

(async () => {
  const browser = await launch();
  {
    const { ctx, page, errors } = await open(browser, { width: 1280, height: 900 });
    await pickView(page, 'series'); await page.waitForTimeout(200);
    const block = page.locator('.series-block', { hasText: 'Verse' }).first();
    await block.locator('.series-chev').click(); await page.waitForTimeout(150);
    await block.locator('.order-pick', { hasText: 'Custom' }).click(); await page.waitForTimeout(150);
    await block.locator('.order-arrange').click(); await page.waitForTimeout(150);
    const cards = () => page.locator('#orderList .sed-title').allInnerTexts();
    const card = t => page.locator('#orderList .sed-card', { hasText: t });
    const box = page.locator('#orderList .order-num-input');

    await card('Four').locator('.order-num').click();
    check('tapping a number turns it into a box holding that number, selected',
      await box.count() === 1 && await box.inputValue() === '4' && await box.evaluate(el => document.activeElement === el && el.selectionStart === 0 && el.selectionEnd === 1));
    await page.keyboard.type('1'); await page.keyboard.press('Enter'); await page.waitForTimeout(100);
    check('typing 1 and Enter moves the book to the top', J(await cards()) === J(['Four', 'One', 'Two', 'Three', 'Five']), J(await cards()));
    check('…the numbers follow, and focus stays on the moved row\'s number',
      J(await page.locator('#orderList .order-num').allInnerTexts()) === J(['1', '2', '3', '4', '5']) &&
      await card('Four').locator('.order-num').evaluate(el => document.activeElement === el));

    await card('Four').locator('.order-num').click(); await page.keyboard.type('3'); await page.keyboard.press('Enter'); await page.waitForTimeout(100);
    check('a place in the middle puts it there', J(await cards()) === J(['One', 'Two', 'Four', 'Three', 'Five']), J(await cards()));

    await card('One').locator('.order-num').click(); await page.keyboard.type('99'); await page.keyboard.press('Enter'); await page.waitForTimeout(100);
    check('a place past the end means the bottom', J(await cards()) === J(['Two', 'Four', 'Three', 'Five', 'One']), J(await cards()));

    await card('Five').locator('.order-num').click(); await page.keyboard.type('2'); await page.keyboard.press('Escape'); await page.waitForTimeout(100);
    check('Escape leaves the row where it was and the arranger open',
      J(await cards()) === J(['Two', 'Four', 'Three', 'Five', 'One']) && await page.locator('#orderModal.open').count() === 1 && await box.count() === 0);

    await card('Five').locator('.order-num').click(); await page.keyboard.type('x'); await page.keyboard.press('Enter'); await page.waitForTimeout(100);
    check('not a number: nothing moves', J(await cards()) === J(['Two', 'Four', 'Three', 'Five', 'One']));

    await card('Three').locator('.order-num').click(); await page.keyboard.type('1');
    await page.locator('#orderTitle').click(); await page.waitForTimeout(100);
    check('leaving the box moves the row too', J(await cards()) === J(['Three', 'Two', 'Four', 'Five', 'One']), J(await cards()));

    check('the top row\'s ⇈ and the bottom row\'s ⇊ are off',
      await card('Three').getByRole('button', { name: /to the top/ }).isDisabled() && await card('One').getByRole('button', { name: /to the bottom/ }).isDisabled());
    await card('Five').getByRole('button', { name: /to the top/ }).click(); await page.waitForTimeout(100);
    check('⇈ moves a row to the top', J(await cards()) === J(['Five', 'Three', 'Two', 'Four', 'One']), J(await cards()));
    check('…and focus stays with it (on its ⇊)', await card('Five').getByRole('button', { name: /to the bottom/ }).evaluate(el => document.activeElement === el));
    await card('Three').getByRole('button', { name: /to the bottom/ }).click(); await page.waitForTimeout(100);
    check('⇊ moves a row to the bottom', J(await cards()) === J(['Five', 'Two', 'Four', 'One', 'Three']), J(await cards()));

    await page.locator('#orderStories').getByRole('button', { name: /Add Interlude/ }).click(); await page.waitForTimeout(100);
    await card('Interlude').locator('.order-num').click(); await page.keyboard.type('2'); await page.keyboard.press('Enter'); await page.waitForTimeout(100);
    check('an added story takes a typed place too', J(await cards()) === J(['Five', 'Interlude', 'Two', 'Four', 'One', 'Three']), J(await cards()));

    // Leaving unsaved: a tap outside asks first; saying no keeps the arranger and its changes.
    let asked = '';
    page.removeAllListeners('dialog'); page.once('dialog', d => { asked = d.message(); d.dismiss(); });
    await page.mouse.click(5, 5); await page.waitForTimeout(150);
    check('a tap outside with unsaved changes asks before leaving, and No keeps them',
      /without saving/.test(asked) && await page.locator('#orderModal.open').count() === 1 && (await cards())[1] === 'Interlude', asked);
    page.on('dialog', d => d.accept());
    await page.locator('#orderModal .btn-primary', { hasText: 'Save' }).click(); await page.waitForTimeout(300);
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('myLibrary')));
    const at = t => stored.find(b => b.id === ID[t]).customOrders?.Custom;
    check('Save stores the places', J(['Five', 'Two', 'Four', 'One', 'Three'].map(at)) === J([1, 3, 4, 5, 6]) &&
      stored.find(b => b.id === ID.Tales).stories[0].customOrders?.Custom === 2, J(stored.map(b => b.customOrders)));
    await block.locator('.order-arrange').click(); await page.waitForTimeout(150);
    asked = ''; page.removeAllListeners('dialog'); page.once('dialog', d => { asked = d.message(); d.accept(); });
    await page.mouse.click(5, 5); await page.waitForTimeout(150);
    check('with nothing changed, a tap outside just closes', !asked && await page.locator('#orderModal.open').count() === 0);
    page.on('dialog', d => d.accept());
    check('no page errors', !errors.length, errors.join('; '));
    await ctx.close();
  }
  {
    // A phone: the extra buttons fit, and a tap opens the box.
    const { ctx, page, errors } = await open(browser, { width: 360, height: 740 }, true, LONG);
    await pickView(page, 'series'); await page.waitForTimeout(200);
    await page.locator('.series-block', { hasText: 'Verse' }).first().locator('.series-row').click(); await page.waitForTimeout(250);
    const sheet = page.locator('#seriesBody');
    await sheet.locator('.order-pick', { hasText: 'Custom' }).tap(); await page.waitForTimeout(200);
    await sheet.locator('.order-arrange').tap(); await page.waitForTimeout(200);
    const fits = await page.locator('#orderList .sed-card').evaluateAll(els => els.every(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth));
    check('on a phone every row fits its width', fits);
    const inView = async () => { const r = await page.locator('#orderModal').getByRole('button', { name: 'Save', exact: true }).boundingBox(); return r && r.y >= 0 && r.y + r.height <= 740; };
    const before = await inView();
    await page.locator('#orderBody').evaluate(el => { el.scrollTop = 0; });
    const atTop = await inView();
    check('Save stays on screen in a list longer than the screen', before && atTop &&
      await page.locator('#orderBody').evaluate(el => el.scrollHeight > el.clientHeight));
    await page.locator('#orderList .sed-card', { hasText: 'Five' }).locator('.order-num').tap();
    await page.locator('#orderList .order-num-input').fill('1'); await page.keyboard.press('Enter'); await page.waitForTimeout(100);
    check('on a phone a tapped number takes a new place', (await page.locator('#orderList .sed-title').first().innerText()) === 'Five');
    check('no page errors on a phone', !errors.length, errors.join('; '));
    await ctx.close();
  }
  await browser.close();
  process.exit(finish() ? 1 : 0);
})().catch(crash);
