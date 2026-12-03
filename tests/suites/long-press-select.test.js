// Touch and hold on a card or row starts selecting with it chosen
// (js/app/bulk-edit.js). Not for a quick tap, a finger that moves, a mouse,
// or a button inside a row; the tap that ends the hold does not also open the
// details. Synthetic pointer events, so it runs the same in WebKit.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const BOOKS = [1, 2, 3].map(n => ({ id: 1700000000000 + n, title: `Book ${n}`, author: 'A', status: 'want', copies: [{ format: 'ebook' }] }));
const MEDIA = [{ id: 1700000000101, title: 'Alien', type: 'movie', status: 'want', copies: [{ format: 'dvd' }] }];
const GAMES = [{ id: 1700000000201, title: 'Hades', status: 'want', copies: [{ platform: 'pc', store: 'steam' }] }];

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route(/openlibrary\.org/, r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(([b, m, g]) => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify(b)); localStorage.setItem('mediaLibrary', JSON.stringify(m));
    localStorage.setItem('videoGames', JSON.stringify(g)); localStorage.setItem('bookWishlist', '[]');
    localStorage.setItem('activeTab', 'books'); localStorage.setItem('viewMode', 'card');
  }, [BOOKS, MEDIA, GAMES]);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(800);

  // A finger (or mouse) on an element: down, an optional wait and move, up, then the click a tap ends with.
  const touch = (sel, { hold = 0, move = 0, type = 'touch', click = true } = {}) => page.evaluate(async ([sel, hold, move, type, click]) => {
    const el = document.querySelector(sel); const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const ev = (name, dx = 0, dy = 0) => el.dispatchEvent(new PointerEvent(name, { bubbles: true, cancelable: true, composed: true, pointerId: 7, pointerType: type, isPrimary: true, clientX: x + dx, clientY: y + dy }));
    ev('pointerdown');
    if (move) { await new Promise(r => setTimeout(r, 100)); ev('pointermove', move, 0); }
    await new Promise(r => setTimeout(r, hold));
    ev('pointerup', move, 0);
    if (click) el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y }));
  }, [sel, hold, move, type, click]);
  const state = () => page.evaluate(() => ({ on: bulkActive(), ids: bulkActive() ? [..._bulk.ids].map(i => i % 1000) : [], detail: document.getElementById('detail')?.classList?.contains('open') || !!document.querySelector('#detailModal.open, .detail-backdrop.open') }));
  const card = n => `#booksGrid [data-detail="books:${1700000000000 + n}"]`;

  await touch(card(1));
  let s = await state();
  check('a quick tap opens the details, as before', !s.on && s.detail, J(s));
  await page.evaluate(() => closeDetail());

  await touch(card(2), { hold: 700 });
  s = await state();
  check('touch and hold starts selecting with that book chosen', s.on && J(s.ids) === '[2]', J(s));
  check('…and the tap that ends the hold does not open (or deselect) it', !s.detail);
  check('the selection bar is up', await page.locator('#bulkBar').isVisible() && /1 book selected/.test(await page.textContent('#bulkCount')));
  await touch(card(3));
  check('then a tap adds another, as in any selection', J((await state()).ids) === '[2,3]');
  await page.evaluate(() => endBulk());

  await touch(card(1), { hold: 700, move: 40 });
  check('a finger that moves is a drag, not a hold', !(await state()).on);
  await touch(card(1), { hold: 200 });
  await page.evaluate(() => closeDetail());
  check('a short press is not a hold either', !(await state()).on);
  await touch(card(1), { hold: 700, type: 'mouse' });
  await page.evaluate(() => closeDetail());
  check('a mouse does not start it (that is what Select is for)', !(await state()).on);

  // the next tap after a hold is a normal tap
  await touch(card(1), { hold: 700 });
  await page.waitForTimeout(600);
  await touch(card(3));
  check('a tap after the hold, a moment later, selects normally', J((await state()).ids) === '[1,3]', J(await state()));
  await page.evaluate(() => endBulk());

  // list view, other tabs
  await page.evaluate(() => { setView('list'); }); await page.waitForTimeout(300);
  await touch(`#booksGrid [data-detail="books:${1700000000002}"]`, { hold: 700 });
  check('list rows work too', J((await state()).ids) === '[2]');
  await page.evaluate(() => endBulk());
  await touch(`#booksGrid [data-detail="books:${1700000000003}"] button[onclick*="openEditModal"]`, { hold: 700 }).catch(() => {});
  check('a hold on a button inside a row does not start it', !(await state()).on);
  await page.evaluate(() => { closeModal?.(); setView('card'); switchTab('media'); }); await page.waitForTimeout(300);
  await touch('#altContent [data-detail^="media:"]', { hold: 700 });
  check('Movies & TV: hold selects the title', J((await state()).ids) === '[101]', J(await state()));
  await page.evaluate(() => { endBulk(); switchTab('games'); }); await page.waitForTimeout(300);
  await touch('#altContent [data-detail^="games:"]', { hold: 700 });
  check('Games: hold selects the game', J((await state()).ids) === '[201]', J(await state()));

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
