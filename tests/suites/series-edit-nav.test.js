// Editing a book from the Series view offers "Save & previous" and "Save &
// next" (js/app/modals.js): save, then open the edit form on the book before
// or after it in the series, in the order the series is showing — its
// sub-series sections, or the reading order picked for it.
const { launch, BASE, reporter, pickView } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
let nextId = 1700000000001;
const bk = (title, series, subseries, extra = {}) => ({ id: nextId++, title, author: 'Ann Writer', status: 'want', formats: ['ebook'], series, ...(subseries ? { subseries } : {}), ...extra });

const BOOKS = [
  bk('Final Empire', 'Big Verse', 'Mist Saga #1', { year: '2006' }),
  bk('Well', 'Big Verse', 'Mist Saga #2', { year: '2007' }),
  bk('Way of Kings', 'Big Verse', 'Light Archive #1', { year: '2010' }),
  bk('Alloy', 'Big Verse', 'Mist Saga #4', { year: '2011' }),
  bk('Warbreaker', 'Big Verse', '', { year: '2009' }),
  bk('Plain One', 'Plain #1'), bk('Plain Two', 'Plain #2'), bk('Plain Three', 'Plain #3'),
  bk('Lonely', ''),
];
const ID = Object.fromEntries(BOOKS.map(b => [b.title, b.id]));

async function open(browser, viewport, mobile, view = 'card') {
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
  if (view === 'series') { await pickView(page, 'series'); await page.waitForTimeout(200); }
  return { ctx, page, errors };
}
const stored = (page, title, f) => page.evaluate(([id, f]) => (JSON.parse(localStorage.getItem('myLibrary')).find(b => b.id === id) || {})[f], [ID[title], f]);
const shown = page => page.evaluate(() => ({
  open: document.getElementById('modal').classList.contains('open'),
  title: document.getElementById('f-title').value,
  prev: !document.getElementById('f-savePrev').hidden && getComputedStyle(document.getElementById('f-savePrev')).display !== 'none',
  next: !document.getElementById('f-saveNext').hidden && getComputedStyle(document.getElementById('f-saveNext')).display !== 'none',
}));
async function editFromSheetRow(page, title) {
  await page.click(`#seriesBody [data-detail="books:${ID[title]}"]`);
  await page.waitForSelector('#detailModal.open');
  await page.locator('#detailModal .detail-actions button', { hasText: 'Edit' }).click();
  await page.waitForTimeout(100);
}

(async () => {
  const browser = await launch();
  const errors = [];

  // ── phone: the Series sheet ─────────────────────────────────────────
  { const { ctx, page, errors: e } = await open(browser, { width: 390, height: 844 }, true, 'series'); errors.push(...e);
    await page.locator('.series-block', { hasText: 'Big Verse' }).first().locator('.series-row').click();
    await page.waitForTimeout(200);
    const sheetOrder = await page.evaluate(() => [...new Set([...document.querySelectorAll('#seriesBody .series-sheet-list [data-detail]')].map(el => el.dataset.detail))]);
    const first = BOOKS.find(b => `books:${b.id}` === sheetOrder[0]).title;
    await editFromSheetRow(page, first);
    let s = await shown(page);
    check('the first book of a series offers Save & next but not Save & previous', s.open && !s.prev && s.next, J(s));
    check('Save & next names the book it goes to', /“.+”/.test(await page.getAttribute('#f-saveNext', 'title')));

    // Walk the whole series with Save & next, noting each book on the way.
    await page.fill('#f-notes', 'edited on the way');
    const walked = [s.title];
    for (let i = 0; i < 10 && (await shown(page)).next; i++) {
      await page.click('#f-saveNext'); await page.waitForTimeout(200);
      walked.push((await shown(page)).title);
    }
    const sheetTitles = sheetOrder.map(d => BOOKS.find(b => `books:${b.id}` === d).title);
    check('Save & next walks the series in the order the sheet lists it', J(walked) === J(sheetTitles), `${J(walked)} vs ${J(sheetTitles)}`);
    check('…saving each book on the way', await stored(page, first, 'notes') === 'edited on the way');
    s = await shown(page);
    check('the last book offers Save & previous only', s.open && s.prev && !s.next, J(s));

    await page.check('input[name="status"][value="read"]', { force: true });
    await page.click('#f-savePrev'); await page.waitForTimeout(200);
    s = await shown(page);
    check('Save & previous goes back one book', s.title === walked[walked.length - 2], s.title);
    check('…having saved the one it left', await stored(page, walked[walked.length - 1], 'status') === 'read');
    check('the series sheet behind is still open and up to date', await page.locator('#seriesModal.open').count() === 1 &&
      /\bRead\b/.test(await page.locator(`#seriesBody [data-detail="books:${ID[walked[walked.length - 1]]}"] .vol-row-sub`).innerText()));

    // A save that stops (no title) stays on the book.
    await page.fill('#f-title', '');
    await page.click('#f-saveNext'); await page.waitForTimeout(150);
    s = await shown(page);
    check('a save that cannot go through does not move on', s.open && s.title === '', J(s));
    await page.click('#modal .modal-footer button.btn:not([id])'); // Cancel
    await page.waitForTimeout(150);

    // The buttons fit the phone footer.
    await page.evaluate(id => openEditModal(id), ID['Well']); await page.waitForTimeout(100);
    const fit = await page.evaluate(() => {
      const f = document.querySelector('#modal .modal-footer').getBoundingClientRect();
      return [...document.querySelectorAll('#modal .modal-footer .btn')].filter(b => b.offsetParent).every(b => { const r = b.getBoundingClientRect(); return r.left >= f.left - 1 && r.right <= f.right + 1; });
    });
    check('every footer button fits inside the phone form', fit);
    await page.evaluate(() => closeModal());
    await ctx.close();
  }

  // ── desktop: a picked reading order, a plain series, no series ──────
  { const { ctx, page, errors: e } = await open(browser, { width: 1280, height: 900 }, false, 'series'); errors.push(...e);
    await page.evaluate(() => localStorage.setItem('readingOrders', JSON.stringify({ [seriesKey('Big Verse')]: 'pub' })));
    // Publication: Final Empire 2006, Well 2007, Warbreaker 2009, Way of Kings 2010, Alloy 2011.
    await page.evaluate(id => openEditModal(id), ID['Well']); await page.waitForTimeout(100);
    await page.click('#f-saveNext'); await page.waitForTimeout(150);
    check('in Publication order, Save & next follows the years', (await shown(page)).title === 'Warbreaker', (await shown(page)).title);
    await page.click('#f-savePrev'); await page.waitForTimeout(150);
    check('…and Save & previous goes back by them', (await shown(page)).title === 'Well');
    await page.evaluate(() => closeModal());

    await page.evaluate(id => openEditModal(id), ID['Plain Two']); await page.waitForTimeout(100);
    let s = await shown(page);
    check('a book in the middle of a plain series offers both', s.prev && s.next, J(s));
    const row = await page.evaluate(() => {
      const ys = [...document.querySelectorAll('#modal .modal-footer .btn')].filter(b => b.offsetParent).map(b => Math.round(b.getBoundingClientRect().top));
      return new Set(ys).size;
    });
    check('on a wide screen the footer stays one row', row === 1, String(row));
    await page.click('#f-saveNext'); await page.waitForTimeout(150);
    check('…and Save & next opens #3', (await shown(page)).title === 'Plain Three');
    await page.evaluate(() => closeModal());

    await page.evaluate(id => openEditModal(id), ID['Lonely']); await page.waitForTimeout(100);
    s = await shown(page);
    check('a book in no series offers neither', !s.prev && !s.next, J(s));
    await page.evaluate(() => closeModal());
    await page.evaluate(() => openAddModal()); await page.waitForTimeout(100);
    s = await shown(page);
    check('the Add form offers neither', !s.prev && !s.next, J(s));
    await page.evaluate(() => closeModal());

    // Outside the Series view: just Save book, as before.
    await pickView(page, 'card'); await page.waitForTimeout(150);
    await page.evaluate(id => openEditModal(id), ID['Plain Two']); await page.waitForTimeout(100);
    s = await shown(page);
    check('outside the Series view the form offers neither', !s.prev && !s.next, J(s));
    await page.evaluate(() => closeModal());
    await ctx.close();
  }

  check('no page errors', errors.length === 0, errors.join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
