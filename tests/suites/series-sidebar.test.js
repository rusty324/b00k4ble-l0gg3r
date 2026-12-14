// The Series view's universe sidebar and Data checks: series grouped into
// universes by name prefix (Star Wars: Legends + Star Wars), counts, filtering
// the list by universe, and the checks (shared numbers, sparse parent numbers,
// a name that is both a series and a sub-series) with jump-to-series.
const { launch, BASE, reporter, pickView } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
let nextId = 1700000000001;
const bk = (title, series, subseries, extra = {}) => ({ id: nextId++, title, author: 'Ann Writer', status: 'want', formats: ['ebook'], series, ...(subseries ? { subseries } : {}), ...extra });

const BOOKS = [
  bk('Final Empire', 'Big Verse', 'Mist Saga #1', { status: 'read' }), bk('Well', 'Big Verse', 'Mist Saga #2'), bk('Alloy', 'Big Verse', 'Mist Saga #3'),
  bk('Stray Mist', 'Mist Saga #1'),                                   // same name as a sub-series elsewhere
  bk('Heir', 'Star Wars: Legends', 'Thrawn #1'), bk('Dark Force', 'Star Wars: Legends', 'Thrawn #2'), bk('Last Command', 'Star Wars: Legends', 'Thrawn #3'),
  bk('Aftermath', 'Star Wars', 'Aftermath #1'), bk('Visions', 'Star Wars (Unsorted)'),
  bk('Sp1', 'Sparse Verse #1', 'Part #1'), bk('Sp2', 'Sparse Verse #2', 'Part #2'), bk('Sp3', 'Sparse Verse #9', 'Other Part #1'),
  bk('Sp4', 'Sparse Verse #10', 'Other Part #2'), bk('Sp5', 'Sparse Verse #12', 'Third Part #1'),   // 5 numbers out of #1-12
  bk('Twin A', 'Collide #1'), bk('Twin B', 'Collide #1'),
  bk('Plain One', 'Plain #1'), bk('Lonely', ''),
];
async function open(browser, viewport, mobile) {
  const ctx = await browser.newContext({ viewport, ...(mobile ? { isMobile: true, hasTouch: true } : {}) });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route('**/openlibrary.org/**', r => r.abort());
  await ctx.route('**/googleapis.com/**', r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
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

const SHOT = process.env.SHOT;
(async () => {
  const browser = await launch();
  const errors = [];

  { const { ctx, page, errors: e } = await open(browser, { width: 1280, height: 900 }); errors.push(...e);
    check('no sidebar outside the Series view', await page.locator('#seriesSide').isHidden());
    await pickView(page, 'series'); await page.waitForTimeout(250);
    check('the Series view has a universe sidebar beside the list', await page.locator('#seriesSide').isVisible() &&
      await page.locator('#seriesSide').evaluate(el => el.getBoundingClientRect().right <= document.querySelector('#booksGrid').getBoundingClientRect().left + 1));
    const items = (await page.locator('#seriesSide .side-item').allInnerTexts()).map(norm);
    check('universes by name prefix, biggest first, with whole-library counts', J(items) ===
      J(['All books 18', 'Sparse Verse 5', 'Star Wars 5', 'Big Verse 3', 'Other series 4', 'No series 1']), J(items));
    check('All books starts selected', await page.locator('#seriesSide .side-item.on').innerText().then(t => /All books/.test(t)));
    await page.locator('#seriesSide .side-item', { hasText: 'Star Wars' }).click(); await page.waitForTimeout(200);
    check('choosing Star Wars lists its three series and nothing else', J((await page.locator('.series-row .series-name').allInnerTexts()).sort()) ===
      J(['Star Wars', 'Star Wars (Unsorted)', 'Star Wars: Legends'].sort()), J(await page.locator('.series-row .series-name').allInnerTexts()));
    check('…and the summary counts its books', /5 books|5 of 18 books/.test(norm(await page.innerText('#booksSummary'))), norm(await page.innerText('#booksSummary')));
    await page.locator('#seriesSide .side-item', { hasText: 'No series' }).click(); await page.waitForTimeout(200);
    check('No series shows the standalone', J(await page.locator('.series-row .series-name').allInnerTexts()) === J(['Lonely']));
    await page.locator('#seriesSide .side-item', { hasText: 'All books' }).click(); await page.waitForTimeout(200);

    const checks = (await page.locator('#seriesSide .check-item').allInnerTexts()).map(norm);
    check('Data checks counts what it found', /Data checks · 3/.test(norm(await page.locator('.side-checks > summary').innerText())), norm(await page.locator('.side-checks > summary').innerText()));
    check('a shared number is reported', checks.includes('Collide #1 is used by two books.'), J(checks));
    check('a name that is a series and a sub-series is reported', checks.some(t => /^Mist Saga is a series on 1 book and a sub-series of Big Verse on 3\. Merge them\.$/.test(t)), J(checks));
    check('sparse parent numbers are reported', checks.some(t => /^Sparse Verse has 5 numbered books out of #1–12/.test(t)), J(checks));
    if (SHOT) await page.screenshot({ path: SHOT + '-side.png' });
    await page.locator('#seriesSide .check-item', { hasText: 'Collide #1' }).click(); await page.waitForTimeout(300);
    check('tapping a check jumps to that series, expanded', J(await page.locator('.series-row .series-name').allInnerTexts()).includes('Collide') &&
      await page.locator('.series-block.open', { hasText: 'Twin A' }).count() === 1 && await page.locator('#seriesSide .side-item.on').innerText().then(t => /Other series/.test(t)));
    await page.locator('#seriesSide .side-item', { hasText: 'All books' }).click();
    await ctx.close(); }

  { const { ctx, page, errors: e } = await open(browser, { width: 390, height: 844 }, true); errors.push(...e);
    await pickView(page, 'series'); await page.waitForTimeout(250);
    check('on a phone the universes are a row of chips above the list', await page.locator('#seriesSide .side-nav').evaluate(el => getComputedStyle(el).flexDirection === 'row') &&
      await page.locator('#seriesSide .side-item').first().evaluate(el => el.getBoundingClientRect().height >= 44));
    check('on a phone Data checks starts collapsed', await page.locator('.side-checks').evaluate(el => !el.open));
    await page.locator('.side-checks > summary').click();
    check('…and opens on a tap', await page.locator('.side-checks').evaluate(el => el.open) && await page.locator('#seriesSide .check-item').first().isVisible());
    await ctx.close(); }

  { const { ctx, page, errors: e } = await open(browser, { width: 1280, height: 900 }); errors.push(...e);
    await pickView(page, 'series'); await page.waitForTimeout(200);
    await page.locator('#viewToggle [data-view="list"]').click(); await page.waitForTimeout(200);
    check('leaving the Series view hides the sidebar', await page.locator('#seriesSide').isHidden());
    await ctx.close(); }

  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
  process.exit(finish() ? 1 : 0);
})().catch(crash);
