// Reading orders in the Series view (js/app/reading-orders.js): an expanded
// series offers Series / Publication / Chronological / Custom. Publication is
// worked out from each book's First published year; Chronological and Custom
// are arranged by hand (drag or ↑ ↓) and stored as each book's chronoOrder /
// customOrder, which sync field by field like any other book field.
const { launch, BASE, reporter, pickView, detailFact } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const b64 = s => Buffer.from(s).toString('base64');
const unb64 = s => Buffer.from(s, 'base64').toString('utf8');
let nextId = 1700000000001;
const bk = (title, series, subseries, extra = {}) => ({ id: nextId++, title, author: 'Ann Writer', status: 'want', formats: ['ebook'], series, ...(subseries ? { subseries } : {}), ...extra });

const BOOKS = [
  bk('Final Empire', 'Big Verse', 'Mist Saga #1', { status: 'read', year: '2006' }),
  bk('Well', 'Big Verse', 'Mist Saga #2', { year: '2007' }),
  bk('Way of Kings', 'Big Verse', 'Light Archive #1', { year: '2010' }),
  bk('Alloy', 'Big Verse', 'Mist Saga #4', { year: '2011' }),
  bk('Warbreaker', 'Big Verse', '', { year: '2009' }),
  bk('Edgedancer', 'Big Verse', 'Light Archive #2.5'),
  // a plain series from before any of this: untouched
  bk('Plain One', 'Plain #1'), bk('Plain Two', 'Plain #2'),
  bk('Lonely', 'Solo #1'),
];
const ID = Object.fromEntries(BOOKS.map(b => [b.title, b.id]));

async function open(browser, viewport, mobile) {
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
  }, BOOKS);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(700);
  return { ctx, page, errors };
}
const norm = t => t.replace(/\s+/g, ' ').trim();
const stored = (page, title, f) => page.evaluate(([id, f]) => (JSON.parse(localStorage.getItem('myLibrary')).find(b => b.id === id) || {})[f], [ID[title], f]);

(async () => {
  const browser = await launch();
  const errors = [];

  // ── desktop: inline ─────────────────────────────────────────────────
  { const { ctx, page, errors: e } = await open(browser, { width: 1280, height: 900 }); errors.push(...e);
    await pickView(page, 'series'); await page.waitForTimeout(200);
    const block = page.locator('.series-block', { hasText: 'Big Verse' }).first();
    await block.locator('.series-chev').click(); await page.waitForTimeout(150);
    const picks = block.locator('.order-pick');
    check('an expanded series offers its orders and a new one, Series first and chosen',
      J(await picks.allInnerTexts()) === J(['Series', 'Publication', 'Chronological', 'Custom', '＋ New']) &&
      await block.locator('.order-pick[aria-pressed="true"]').innerText() === 'Series', J(await picks.allInnerTexts()));
    check('Series order still shows the sub-series sections', await block.locator('.series-sub').count() === 3);
    const titles = () => block.locator('.order-list .order-title').allInnerTexts();

    await block.locator('.order-pick', { hasText: 'Publication' }).click(); await page.waitForTimeout(150);
    check('Publication lists every book by its First published year, undated last',
      J(await titles()) === J(['Final Empire', 'Well', 'Warbreaker', 'Way of Kings', 'Alloy', 'Edgedancer']), J(await titles()));
    check('…says which have no year', /1 book has no First published year/.test(norm(await block.locator('.order-hint').innerText())));
    check('…shows sub-series place, year and status', /Mist Saga #2 · 2007 · /.test(norm(await block.locator('.order-row').nth(1).innerText())), norm(await block.locator('.order-row').nth(1).innerText()));
    check('…marks the first unread book as next', await block.locator('.order-row.is-next .order-title').innerText() === 'Well');
    check('…has no Arrange button (it is worked out)', await block.locator('.order-arrange').count() === 0);
    check('the sections give way to the list', await block.locator('.series-sub').count() === 0);
    check('the Publication button is pressed', await block.locator('.order-pick[aria-pressed="true"]').innerText() === 'Publication');

    await block.locator('.order-pick', { hasText: 'Chronological' }).click(); await page.waitForTimeout(150);
    check('an unarranged Chronological order is publication order, and says so',
      J(await titles()) === J(['Final Empire', 'Well', 'Warbreaker', 'Way of Kings', 'Alloy', 'Edgedancer']) &&
      /Not arranged yet/.test(await block.locator('.order-hint').innerText()));
    await block.locator('.order-arrange').click(); await page.waitForTimeout(150);
    check('Arrange opens the arranger with every book', await page.locator('#orderModal.open #orderList .sed-card').count() === 6 &&
      /Chronological order: Big Verse/.test(await page.locator('#orderTitle').innerText()));
    // ↑ on Edgedancer (last) once: before Alloy
    await page.locator('#orderList .sed-card', { hasText: 'Edgedancer' }).getByRole('button', { name: /up/ }).click();
    const arr = () => page.locator('#orderList .sed-title').allInnerTexts();
    check('↑ moves a book up one place', J((await arr()).slice(-2)) === J(['Edgedancer', 'Alloy']), J(await arr()));
    // drag Warbreaker's handle to the top
    const h = await page.locator('#orderList .sed-card', { hasText: 'Warbreaker' }).locator('.sed-handle').boundingBox();
    const top = await page.locator('#orderList .sed-card').first().boundingBox();
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2); await page.mouse.down();
    for (let y = h.y + h.height / 2; y > top.y + 4; y -= 12) await page.mouse.move(h.x + h.width / 2, y);
    await page.mouse.move(h.x + h.width / 2, top.y + 2); await page.mouse.up(); await page.waitForTimeout(100);
    check('dragging by the handle moves a book', (await arr())[0] === 'Warbreaker', J(await arr()));
    await page.locator('#orderModal').getByRole('button', { name: 'Save', exact: true }).click(); await page.waitForTimeout(200);
    const chrono = ['Warbreaker', 'Final Empire', 'Well', 'Way of Kings', 'Edgedancer', 'Alloy'];
    check('Save closes the arranger and the list follows the new order', !(await page.locator('#orderModal.open').count()) && J(await titles()) === J(chrono), J(await titles()));
    check('each book stores its place as chronoOrder',
      J(await Promise.all(chrono.map(t => stored(page, t, 'chronoOrder')))) === J([1, 2, 3, 4, 5, 6]));
    check('Custom is not touched by arranging Chronological', (await Promise.all(chrono.map(t => stored(page, t, 'customOrders')))).every(v => v === undefined));
    check('the places are stamped for sync, field by field', await page.evaluate(id => (stampsFor('books')[id] || {}).chronoOrder > 0, ID.Warbreaker));
    check('arranging is not "Recently updated" for every book in it', await page.evaluate(id => updatedAtOf('books')(books.find(b => b.id === id)) === id, ID.Warbreaker));

    await block.locator('.order-pick', { hasText: 'Custom' }).click(); await page.waitForTimeout(150);
    check('Custom starts as publication order', (await titles())[0] === 'Final Empire', J(await titles()));

    // the order chosen is remembered on this device
    await page.reload(); await page.waitForTimeout(700);
    await pickView(page, 'series').catch(() => {}); await page.waitForTimeout(150);
    const block2 = page.locator('.series-block', { hasText: 'Big Verse' }).first();
    if (!(await block2.locator('.order-bar').count())) await block2.locator('.series-chev').click();
    await page.waitForTimeout(150);
    await block2.locator('.order-pick', { hasText: 'Chronological' }).click(); await page.waitForTimeout(150);
    check('after a reload the arranged order is still there', J(await block2.locator('.order-list .order-title').allInnerTexts()) === J(chrono));
    check('the choice of order is kept on this device', await page.evaluate(() => JSON.parse(localStorage.getItem('readingOrders'))['big verse']) === 'chrono',
      await page.evaluate(() => localStorage.getItem('readingOrders')));

    // a book added to the series after arranging goes at the end
    await page.evaluate(() => { books.push(normalizeBook({ id: 1700000000099, title: 'Tress', author: 'A', status: 'want', formats: ['ebook'], series: 'Big Verse', year: '2023' })); save(); render(); });
    await page.waitForTimeout(150);
    const after = await block2.locator('.order-list .order-title').allInnerTexts();
    check('a book added later goes at the end, and the hint says so', after[after.length - 1] === 'Tress' && /1 book was added after you arranged this/.test(await block2.locator('.order-hint').innerText()), J(after));

    // the form: First published, and leaving the series drops the places
    await page.evaluate(id => openEditModal(id), ID.Edgedancer); await page.waitForTimeout(150);
    check('the book form has a First published field', await page.locator('#f-year').isVisible());
    await page.fill('#f-year', '2005'); await page.evaluate(() => saveBook()); await page.waitForTimeout(150);
    check('a year typed in the form is stored', await stored(page, 'Edgedancer', 'year') === '2005');
    await page.evaluate(id => openDetail('books', id), ID.Edgedancer); await page.waitForTimeout(150);
    check('…and shown on the detail sheet', await detailFact(page, 'First published') === '2005', await detailFact(page, 'First published'));
    await page.evaluate(() => closeDetail());
    await block2.locator('.order-pick', { hasText: 'Publication' }).click(); await page.waitForTimeout(150);
    check('…and moves it in publication order', (await block2.locator('.order-list .order-title').allInnerTexts())[0] === 'Edgedancer');
    await page.evaluate(id => openEditModal(id), ID.Alloy); await page.waitForTimeout(100);
    await page.fill('#f-series', 'Other Verse'); await page.evaluate(() => saveBook()); await page.waitForTimeout(150);
    check('a book moved to another series leaves its place behind', await stored(page, 'Alloy', 'chronoOrder') === undefined);

    // Clear
    await block2.locator('.order-pick', { hasText: 'Chronological' }).click(); await page.waitForTimeout(150);
    await block2.locator('.order-arrange').click(); await page.waitForTimeout(150);
    await page.locator('#orderModal').getByRole('button', { name: 'Clear' }).click(); await page.waitForTimeout(200);
    check('Clear removes every place, back to publication order',
      (await Promise.all(['Warbreaker', 'Final Empire', 'Well'].map(t => stored(page, t, 'chronoOrder')))).every(v => v === undefined) &&
      /Not arranged yet/.test(await block2.locator('.order-hint').innerText()));

    // old data and small series
    const plain = page.locator('.series-block', { hasText: 'Plain' }).first();
    await plain.locator('.series-chev').click(); await page.waitForTimeout(150);
    check('a series without sub-series offers orders too, its tiles unchanged', await plain.locator('.order-bar').count() === 1 && await plain.locator('.vol-chip').count() === 2);
    await plain.locator('.order-pick', { hasText: 'Publication' }).click(); await page.waitForTimeout(150);
    check('with no years, publication order follows the numbers and says why',
      J(await plain.locator('.order-list .order-title').allInnerTexts()) === J(['Plain One', 'Plain Two']) && /No book here has a First published year/.test(await plain.locator('.order-hint').innerText()));
    const solo = page.locator('.series-block', { hasText: 'Solo' }).first();
    await solo.locator('.series-chev').click(); await page.waitForTimeout(150);
    check('a one-book series has no order picker', await solo.locator('.order-bar').count() === 0);
    await ctx.close(); }

  // ── phone: the sheet ───────────────────────────────────────────────
  { const { ctx, page, errors: e } = await open(browser, { width: 390, height: 844 }, true); errors.push(...e);
    await pickView(page, 'series'); await page.waitForTimeout(200);
    await page.locator('.series-block', { hasText: 'Big Verse' }).first().locator('.series-row').click(); await page.waitForTimeout(250);
    const sheet = page.locator('#seriesBody');
    check('the phone sheet has the order picker', await sheet.locator('.order-pick').count() === 5);
    const pickBox = await sheet.locator('.order-pick').first().boundingBox();
    check('…with buttons big enough to tap (44px)', pickBox.height >= 44, J(pickBox));
    await sheet.locator('.order-pick', { hasText: 'Custom' }).tap(); await page.waitForTimeout(200);
    check('picking an order keeps the sheet open and lists the books', await page.locator('#seriesModal.open').count() === 1 && await sheet.locator('.order-row').count() === 6);
    await sheet.locator('.order-arrange').tap(); await page.waitForTimeout(200);
    check('Arrange opens over the sheet', await page.locator('#orderModal.open').isVisible() && await page.locator('#seriesModal.open').count() === 1);
    await page.locator('#orderList .sed-card', { hasText: 'Well' }).getByRole('button', { name: /up/ }).tap();
    await page.locator('#orderList .sed-card', { hasText: 'Well' }).getByRole('button', { name: /up/ }).isDisabled();
    await page.keyboard.press('Escape'); await page.waitForTimeout(150);
    check('Escape closes the arranger first, not the sheet', await page.locator('#orderModal.open').count() === 0 && await page.locator('#seriesModal.open').count() === 1);
    check('…and Cancel by Escape saves nothing', await stored(page, 'Well', 'customOrders') === undefined);
    await sheet.locator('.order-arrange').tap(); await page.waitForTimeout(200);
    await page.locator('#orderList .sed-card', { hasText: 'Well' }).getByRole('button', { name: /up/ }).tap();
    await page.locator('#orderModal').getByRole('button', { name: 'Save', exact: true }).tap(); await page.waitForTimeout(250);
    check('saving from the sheet shows the new order in the sheet', (await sheet.locator('.order-title').allInnerTexts())[0] === 'Well' && await page.locator('#seriesModal.open').count() === 1,
      J(await sheet.locator('.order-title').allInnerTexts()));
    check('…stored as its place in the order named Custom', (await stored(page, 'Well', 'customOrders'))?.Custom === 1 && (await stored(page, 'Final Empire', 'customOrders'))?.Custom === 2);
    await sheet.locator('.order-title', { hasText: 'Well' }).tap(); await page.waitForTimeout(250);
    check('tapping a book in the order opens its details', await page.locator('#detailModal.open').count() === 1);
    await ctx.close(); }

  // ── sync: two devices arrange different orders of one series ─────────
  { const PATH = 'data/books.json', remote = { [PATH]: { sha: 'r1', text: J(BOOKS.slice(0, 6)) } }; let shaN = 0;
    const remoteBook = id => JSON.parse(remote[PATH].text).find(r => r.id === id);
    const github = r => {
      const req = r.request();
      const m = new URL(req.url()).pathname.match(/^\/repos\/[^/]+\/[^/]+(?:\/contents\/(.+))?$/);
      if (m && !m[1]) return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      const path = decodeURIComponent(m[1]); const f = remote[path];
      if (req.method() === 'GET') return f
        ? r.fulfill({ status: 200, contentType: 'application/json', body: J({ sha: f.sha, content: b64(f.text) }) })
        : r.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"Not Found"}' });
      const body = JSON.parse(req.postData());
      if (f && body.sha !== f.sha) return r.fulfill({ status: 409, contentType: 'application/json', body: '{"message":"does not match"}' });
      const sha = 's' + (++shaN); remote[path] = { sha, text: unb64(body.content) };
      return r.fulfill({ status: 201, contentType: 'application/json', body: J({ content: { sha } }) });
    };
    const device = async () => {
      const ctx = await browser.newContext();
      await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
      await ctx.route('https://api.github.com/**', github);
      const page = await ctx.newPage(); page.on('pageerror', e => errors.push(e.message));
      await page.addInitScript(() => {
        if (localStorage.getItem('myLibrary')) return;
        localStorage.setItem('myLibrary', '[]');
        for (const k of ['mediaLibrary', 'bookWishlist', 'videoGames']) localStorage.setItem(k, '[]');
        localStorage.setItem('activeTab', 'books');
        localStorage.setItem('booklogger.datarepo', JSON.stringify({ owner: 'me', repo: 'data', branch: 'main' }));
        localStorage.setItem('booklogger.pat', 'ghp_test');
      });
      await page.goto(BASE + '/index.html'); await page.waitForTimeout(1800);
      return { ctx, page };
    };
    const d1 = await device(), d2 = await device();
    check('both devices start with the repo\'s series', (await d1.page.evaluate(() => books.length)) === 6 && (await d2.page.evaluate(() => books.length)) === 6);
    // Each arranges through the arranger's own save path, reversed vs. rotated.
    const arrange = (page, mode, titles) => page.evaluate(([mode, ids]) => {
      openOrderArranger('big verse', mode); _ord.rows = ids; saveOrderArranger();
    }, [mode, titles.map(t => ID[t])]);
    const chrono = ['Warbreaker', 'Final Empire', 'Well', 'Alloy', 'Way of Kings', 'Edgedancer'];
    const custom = ['Edgedancer', 'Alloy', 'Way of Kings', 'Warbreaker', 'Well', 'Final Empire'];
    await arrange(d1.page, 'chrono', chrono); await d1.page.waitForTimeout(1200);
    await arrange(d2.page, 'custom:Custom', custom); await d2.page.waitForTimeout(1500);
    check('the repo keeps both devices\' orders of the same books',
      chrono.every((t, i) => remoteBook(ID[t]).chronoOrder === i + 1) && custom.every((t, i) => remoteBook(ID[t]).customOrders?.Custom === i + 1),
      J(BOOKS.slice(0, 6).map(b => [b.title, remoteBook(b.id).chronoOrder, remoteBook(b.id).customOrders])));
    await d1.page.evaluate(() => ghStore.refresh()); await d1.page.waitForTimeout(800);
    check('device 1 gets device 2\'s custom order and keeps its own chronological one', await d1.page.evaluate(([c1, c2]) =>
      JSON.stringify(orderedBooks('big verse', 'chrono').books.map(b => b.title)) === JSON.stringify(c1) && JSON.stringify(orderedBooks('big verse', 'custom:Custom').books.map(b => b.title)) === JSON.stringify(c2), [chrono, custom]));
    await d1.ctx.close(); await d2.ctx.close(); }

  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
  process.exit(finish() ? 1 : 0);
})().catch(crash);
