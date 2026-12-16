// Selecting books inside the phone Series sheet (touch and hold a row, then
// tap more) must show the selection bar over the sheet. It sat under it:
// the bar was z-index 150, the sheet 190, so the rows got checkmarks and no
// action could be reached. The bar must also not hide the sheet's last row,
// and an action taken from the bar must show in the sheet, not leave it stale.
const { launch, BASE, reporter, pickView, shot } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;

let nextId = 1700000000001;
const bk = (title, series) => ({ id: nextId++, title, author: 'Ann Writer', status: 'want', formats: ['ebook'], series });
const BOOKS = Array.from({ length: 12 }, (_, i) => bk(`Volume ${i + 1}`, `Long Saga #${i + 1}`));

(async () => {
  const browser = await launch();
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
    await ctx.route('**/api.github.com/**', r => r.abort());
    const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(b => {
      if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
      localStorage.setItem('myLibrary', JSON.stringify(b)); localStorage.setItem('mediaLibrary', '[]');
      localStorage.setItem('videoGames', '[]'); localStorage.setItem('bookWishlist', '[]');
      localStorage.setItem('activeTab', 'books'); localStorage.setItem('viewMode', 'card');
    }, BOOKS);
    await page.goto(BASE + '/index.html'); await page.waitForTimeout(700);
    await pickView(page, 'series'); await page.waitForTimeout(200);
    await page.locator('.series-block', { hasText: 'Long Saga' }).first().locator('.series-row').click();
    await page.waitForTimeout(200);
    check('the series sheet is open', await page.locator('#seriesModal.open').count() === 1);

    // A finger held on a row, then lifted (with the click a tap ends with).
    const touch = (id, hold = 0) => page.evaluate(async ([id, hold]) => {
      const el = document.querySelector(`#seriesBody [data-detail="books:${id}"]`);
      el.scrollIntoView({ block: 'center' });
      await new Promise(r => setTimeout(r, 100));   // a scroll cancels a hold
      const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      const ev = name => el.dispatchEvent(new PointerEvent(name, { bubbles: true, cancelable: true, composed: true, pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y }));
      ev('pointerdown'); await new Promise(r => setTimeout(r, hold)); ev('pointerup');
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y }));
    }, [id, hold]);
    await touch(BOOKS[1].id, 700);
    await touch(BOOKS[2].id);
    await page.waitForTimeout(150);
    check('two rows in the sheet are selected', await page.locator('#seriesBody [data-detail].selected').count() === 2);
    check('the sheet stays open while selecting', await page.locator('#seriesModal.open').count() === 1);

    // What is actually on top at the bar's centre and at its Done button.
    const onTop = sel => page.evaluate(sel => {
      const el = document.querySelector(sel); const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { inBar: !!hit && !!hit.closest('#bulkBar'), hit: hit ? (hit.id || hit.className || hit.tagName) : null, top: r.top, bottom: r.bottom, vh: innerHeight };
    }, sel);
    const bar = await onTop('#bulkCount');
    await page.screenshot({ path: shot('series-sheet-select.png') });
    check('the selection bar shows over the series sheet', bar.inBar, J(bar));
    check('the bar is on screen', bar.top >= 0 && bar.bottom <= bar.vh, J(bar));
    check('it says how many are selected', /2 books selected/.test(await page.textContent('#bulkCount')));
    const done = await onTop('#bulkBar .btn-primary');
    check('its buttons can be tapped, not covered by the sheet', done.inBar, J(done));

    // Scrolled to the end, the last row is above the bar, not under it.
    const last = await page.evaluate(() => {
      const body = document.getElementById('seriesBody'); body.scrollTop = body.scrollHeight;
      const rows = body.querySelectorAll('.vol-row'); const r = rows[rows.length - 1].getBoundingClientRect();
      return { rowBottom: r.bottom, barTop: document.getElementById('bulkBar').getBoundingClientRect().top };
    });
    check('the sheet\'s last row can scroll clear of the bar', last.rowBottom <= last.barTop + 1, J(last));

    // An action from the bar changes the books, and the open sheet shows it.
    await page.selectOption('#bulkStatus', 'read');
    await page.waitForTimeout(250);
    const subs = await page.evaluate(ids => ids.map(id => document.querySelector(`#seriesBody [data-detail="books:${id}"] .vol-row-sub`)?.textContent || ''), [BOOKS[1].id, BOOKS[2].id, BOOKS[3].id]);
    check('a bulk status change shows in the open sheet at once', /Read/.test(subs[0]) && /Read/.test(subs[1]) && !/Read/.test(subs[2]), J(subs));
    check('…and the sheet keeps the selection marks', await page.locator('#seriesBody [data-detail].selected').count() === 2);
    check('the sheet is still open after the action', await page.locator('#seriesModal.open').count() === 1);

    // A sheet opened from the bar (genre) is above the bar, as before.
    await page.click('#bulkBar >> text=+ Genre');
    await page.waitForTimeout(150);
    const g = await page.evaluate(() => {
      const m = document.querySelector('#bulkModal .modal'); const r = m.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 20);
      return { inGenre: !!hit && !!hit.closest('#bulkModal') };
    });
    check('the genre sheet opens above the bar', g.inGenre, J(g));
    await page.evaluate(() => closeBulkSheet());

    await page.click('#bulkBar .btn-primary');
    await page.waitForTimeout(100);
    check('Done ends selecting and leaves the sheet open', !(await page.evaluate(() => bulkActive())) && await page.locator('#seriesModal.open').count() === 1);
    check('no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  } catch (e) { await browser.close(); throw e; }
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
