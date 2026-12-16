// The phone Series sheet must show a change to its books at once, without
// being closed and opened again, and keep where it was scrolled to.
// It did not: a book's Edit, saved from a row's detail sheet, left the old
// title in the sheet ("The Icewind Dale Trilogy III: The Halfling's Gem"
// renamed to "The Halfling's Gem"); only bulk actions redrew it. And a merge
// from the selection bar sent the sheet back to its top.
const { launch, BASE, reporter, pickView } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;

let nextId = 1700000000001;
const bk = (title, series, extra = {}) => ({ id: nextId++, title, author: 'Ann Writer', status: 'want', formats: ['ebook'], series, ...extra });
const BOOKS = Array.from({ length: 14 }, (_, i) => bk(`Long Saga ${['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV'][i]}: Volume ${i + 1}`, `Long Saga #${i + 1}`));
// A second copy of #10, to merge from the sheet.
BOOKS.push(bk('Long Saga X: Volume 10', 'Long Saga #10', { formats: ['audio'] }));
const ids = BOOKS.map(b => b.id);

(async () => {
  const browser = await launch();
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
    await ctx.route('**/api.github.com/**', r => r.abort());
    await ctx.route('**/openlibrary.org/**', r => r.abort()); await ctx.route('**/googleapis.com/**', r => r.abort());
    const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', d => d.accept());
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

    const rowTitle = id => page.evaluate(id => document.querySelector(`#seriesBody [data-detail="books:${id}"] .vol-row-title`)?.textContent.trim() || null, id);
    const rowSub = id => page.evaluate(id => document.querySelector(`#seriesBody [data-detail="books:${id}"] .vol-row-sub`)?.textContent.trim() || null, id);
    const scrollTop = () => page.evaluate(() => document.getElementById('seriesBody').scrollTop);
    const scrollTo = id => page.evaluate(async id => {
      document.querySelector(`#seriesBody [data-detail="books:${id}"]`).scrollIntoView({ block: 'center' });
      await new Promise(r => setTimeout(r, 100));
      return document.getElementById('seriesBody').scrollTop;
    }, id);
    const near = (a, b) => Math.abs(a - b) <= 2;

    // ── Edit from a row: tap it, Edit, change the title, Save ───────────
    const before = await scrollTo(ids[8]);
    check('the sheet is scrolled down', before > 100, String(before));
    await page.click(`#seriesBody [data-detail="books:${ids[8]}"]`);
    await page.waitForSelector('#detailModal.open');
    await page.locator('#detailModal .detail-actions button', { hasText: 'Edit' }).click();
    await page.fill('#f-title', 'Volume Nine');
    await page.click('text=Save book');
    await page.waitForTimeout(250);
    check('a title edited from the sheet shows in it at once', /Volume Nine/.test(await rowTitle(ids[8]) || ''), await rowTitle(ids[8]));
    check('the sheet is still open', await page.locator('#seriesModal.open').count() === 1);
    check('…and keeps its scroll', near(await scrollTop(), before), `${before} -> ${await scrollTop()}`);

    // ── Status, by the same form ─────────────────────────────────────────
    await page.click(`#seriesBody [data-detail="books:${ids[9 - 1]}"]`);
    await page.waitForSelector('#detailModal.open');
    await page.locator('#detailModal .detail-actions button', { hasText: 'Edit' }).click();
    await page.check('input[name="status"][value="read"]', { force: true });
    await page.click('text=Save book');
    await page.waitForTimeout(250);
    check('a status edit shows in the sheet', /^Read/.test(await rowSub(ids[8]) || ''), await rowSub(ids[8]));
    check('the header count follows', /1 of 15 read/.test(await page.textContent('#seriesBody .series-label')), await page.textContent('#seriesBody .series-label'));

    // ── Delete from a row's detail sheet ─────────────────────────────────
    const beforeDel = await scrollTo(ids[6]);
    await page.click(`#seriesBody [data-detail="books:${ids[6]}"]`);
    await page.waitForSelector('#detailModal.open');
    await page.locator('#detailModal .detail-actions button', { hasText: 'Delete' }).click();
    await page.waitForTimeout(250);
    check('a deleted book leaves the sheet', await rowTitle(ids[6]) === null);
    check('…its number shows as a gap', /#7\s*Not in your library/.test(await page.textContent('#seriesBody .series-sheet-list')));
    check('…and the sheet keeps its scroll', near(await scrollTop(), beforeDel), `${beforeDel} -> ${await scrollTop()}`);

    // ── A change synced from another device ──────────────────────────────
    const beforeSync = await scrollTop();
    await page.evaluate(id => {
      const recs = books.map(b => (b.id === id ? { ...b, title: 'Synced Title' } : b));
      applySyncedData('books', recs);
      renderPage();
    }, ids[10]);
    await page.waitForTimeout(150);
    check('a synced title shows in the open sheet', /Synced Title/.test(await rowTitle(ids[10]) || ''), await rowTitle(ids[10]));
    check('…without moving it', near(await scrollTop(), beforeSync), `${beforeSync} -> ${await scrollTop()}`);

    // ── Merge from the selection bar ─────────────────────────────────────
    const touch = (id, hold = 0) => page.evaluate(async ([id, hold]) => {
      const el = document.querySelector(`#seriesBody [data-detail="books:${id}"]`);
      el.scrollIntoView({ block: 'center' });
      await new Promise(r => setTimeout(r, 100));
      const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      const ev = name => el.dispatchEvent(new PointerEvent(name, { bubbles: true, cancelable: true, composed: true, pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y }));
      ev('pointerdown'); await new Promise(r => setTimeout(r, hold)); ev('pointerup');
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y }));
    }, [id, hold]);
    // The second #10 is listed after the numbered rows, at the end.
    await touch(ids[14], 700);
    await touch(ids[9]);
    await page.waitForTimeout(150);
    check('two rows are selected for the merge', await page.locator('#seriesBody [data-detail].selected').count() === 2);
    const beforeMerge = await scrollTop();
    check('the sheet is scrolled well down before merging', beforeMerge > 300, String(beforeMerge));
    await page.click('#bulkMergeBtn');
    await page.waitForSelector('#dupesModal.open');
    await page.click('#dupesBody .detail-actions .btn-primary');
    await page.waitForTimeout(300);
    const left = await page.evaluate(([a, b]) => [a, b].filter(id => document.querySelector(`#seriesBody [data-detail="books:${id}"]`)).length, [ids[9], ids[14]]);
    check('the merge leaves one row of the two', left === 1, String(left));
    const after = await scrollTop();
    check('a merge does not send the sheet back to the top', after > 100, `${beforeMerge} -> ${after}`);
    const seen = await page.evaluate(([a, b]) => {
      const el = document.querySelector(`#seriesBody [data-detail="books:${a}"]`) || document.querySelector(`#seriesBody [data-detail="books:${b}"]`);
      const r = el.getBoundingClientRect(), s = document.getElementById('seriesBody').getBoundingClientRect();
      return r.bottom > s.top && r.top < s.bottom;
    }, [ids[9], ids[14]]);
    check('…and the merged book is in view', seen);
    check('the sheet is still open after the merge', await page.locator('#seriesModal.open').count() === 1);

    check('no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  } catch (e) { await browser.close(); throw e; }
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
