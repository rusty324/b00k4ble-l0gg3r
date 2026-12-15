// Tapping a Data check jumps to its series even when that series is not on
// the first page of the Series view (48 entries a page), or is hidden by the
// search box or a filter, and marks the series it landed on.
const { launch, BASE, reporter, pickView } = require('../lib');
const { check, finish, crash } = reporter();
let nextId = 1700000000001;
const bk = (title, series) => ({ id: nextId++, title, author: 'Ann Writer', status: 'want', formats: ['ebook'], series });

// 60 three-book series, then a two-book series with a shared number: sorted
// by "Most books" it is the last entry, on page 2.
const BOOKS = [];
for (let i = 1; i <= 60; i++) for (let n = 1; n <= 3; n++) BOOKS.push(bk(`Filler ${i} vol ${n}`, `Filler ${String(i).padStart(2, '0')} #${n}`));
BOOKS.push(bk('Twin A', 'Zeta Collide #1'), bk('Twin B', 'Zeta Collide #1'));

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
  await pickView(page, 'series'); await page.waitForTimeout(250);
  return { ctx, page, errors };
}
const names = page => page.locator('.series-row .series-name').allInnerTexts();
const onPage = page => page.locator('#pagination .btn-primary').innerText().catch(() => '');

(async () => {
  const browser = await launch();
  const errors = [];

  { const { ctx, page, errors: e } = await open(browser, { width: 1280, height: 900 }); errors.push(...e);
    check('the series starts off the first page', !(await names(page)).includes('Zeta Collide') && await onPage(page) === '1');
    await page.locator('#seriesSide .check-item', { hasText: 'Zeta Collide #1' }).click(); await page.waitForTimeout(300);
    check('tapping its check turns to the page that holds it', (await names(page)).includes('Zeta Collide') && await onPage(page) === '2', await onPage(page));
    const block = page.locator('.series-block', { hasText: 'Zeta Collide' });
    check('…expanded', await block.evaluate(el => el.classList.contains('open')));
    check('…scrolled into view', await block.evaluate(el => { const r = el.getBoundingClientRect(); return r.top >= -1 && r.top < innerHeight; }));
    check('…and marked for a moment', await block.evaluate(el => el.classList.contains('jumped')));

    await page.locator('#pagination button', { hasText: '1' }).first().click(); await page.waitForTimeout(200);
    await page.fill('#searchInput', 'Filler 07'); await page.waitForTimeout(400);
    check('a search can hide the series', !(await names(page)).includes('Zeta Collide'));
    await page.locator('#seriesSide .check-item', { hasText: 'Zeta Collide #1' }).click(); await page.waitForTimeout(300);
    check('tapping its check clears the search that hid it and shows it',
      (await names(page)).includes('Zeta Collide') && await page.inputValue('#searchInput') === '', await page.inputValue('#searchInput'));
    await ctx.close(); }

  { const { ctx, page, errors: e } = await open(browser, { width: 390, height: 844 }, true); errors.push(...e);
    await page.locator('.side-checks > summary').click();
    await page.locator('#seriesSide .check-item', { hasText: 'Zeta Collide #1' }).click(); await page.waitForTimeout(400);
    check('on a phone it turns to the page and opens the series sheet',
      (await names(page)).includes('Zeta Collide') && await page.locator('text=Twin A').first().isVisible());
    await ctx.close(); }

  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
  process.exit(finish() ? 1 : 0);
})().catch(crash);
