// The Series view's sub-series sections: a series whose books carry a
// `subseries` shows one section per sub-series with its own strip and gaps
// (desktop inline, phone sheet), counted on the sub-series' own numbers.
const { launch, BASE, reporter, pickView } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
let nextId = 1700000000001;
const bk = (title, series, subseries, extra = {}) => ({ id: nextId++, title, author: 'Ann Writer', status: 'want', formats: ['ebook'], series, ...(subseries ? { subseries } : {}), ...extra });

const BOOKS = [
  // Cosmere-like: unnumbered parent, two sub-series, one with a gap, one with a third level
  bk('Final Empire', 'Big Verse', 'Mist Saga #1', { status: 'read' }), bk('Well', 'Big Verse', 'Mist Saga #2'),
  bk('Alloy', 'Big Verse', 'Mist Saga #4', { subsubseries: 'Era Two #1' }),
  bk('Way of Kings', 'Big Verse', 'Light Archive #1'), bk('Words', 'Big Verse', 'Light Archive #2'),
  bk('Edgedancer', 'Big Verse', 'Light Archive #2.5'),
  bk('Warbreaker', 'Big Verse'),
  // numbered parent with sub-series (Drizzt-like): parent strip stays
  bk('Homeland', 'Dark Elf #1', 'Trilogy #1'), bk('Exile', 'Dark Elf #2', 'Trilogy #2'),
  // plain series, no sub-series: must be untouched
  bk('Plain One', 'Plain #1'), bk('Plain Three', 'Plain #3'),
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
    await pickView(page, 'series'); await page.waitForTimeout(200);
    const row = norm(await page.locator('.series-block', { hasText: 'Big Verse' }).first().locator('.series-row').innerText());
    check('a series with sub-series says how many, and totals their gaps', /2 sub-series/.test(row) && /1 gap\b/.test(row), row);
    check('an unnumbered parent has no parent strip (no false "missing 1–N")', await page.locator('.series-block', { hasText: 'Big Verse' }).first().locator('.series-row .series-strip').count() === 0);
    check('a series without sub-series is unchanged', /#1–3/.test(norm(await page.locator('.series-block', { hasText: 'Plain' }).first().locator('.series-row').innerText())));
    await page.locator('.series-block', { hasText: 'Big Verse' }).first().locator('.series-chev').click(); await page.waitForTimeout(150);
    const secs = page.locator('.series-block.open .series-sub');
    check('expanding shows one section per sub-series plus a last unnamed one', await secs.count() === 3 &&
      J(await secs.locator('.series-sub-title').allInnerTexts()) === J(['Light Archive', 'Mist Saga', 'Not in a sub-series']), J(await secs.locator('.series-sub-title').allInnerTexts()));
    if (SHOT) await page.screenshot({ path: SHOT + '-desktop.png' });
    check('the volumes header counts on sub-series numbers, not the parent\'s', /5 numbered · 1 other/.test(norm(await page.locator('.series-block.open .series-vols-head span').first().innerText())), norm(await page.locator('.series-block.open .series-vols-head span').first().innerText()));
    const mist = norm(await secs.nth(1).innerText());
    check('a sub-series counts gaps on its own numbers (Mist Saga #3 is missing)', /1 gap/.test(mist) && /Missing #3/.test(mist), mist);
    check('a sub-series with a half-number (#2.5) has no false gap', !/Missing/.test(norm(await secs.nth(0).innerText())) && /no gaps/.test(norm(await secs.nth(0).innerText())), norm(await secs.nth(0).innerText()));
    check('chips show the sub-series number and the third level', /#4/.test(mist) && /Era Two #1/.test(mist), mist);
    check('the strip has an accessible label', /Owned numbers 1 to 4, missing 3/.test(await secs.nth(1).locator('.series-strip').getAttribute('aria-label') || ''));
    // numbered parent keeps its strip and still gets sections
    await page.locator('.series-block', { hasText: 'Dark Elf' }).first().locator('.series-chev').click(); await page.waitForTimeout(150);
    check('a numbered parent keeps its strip and gets its sections', await page.locator('.series-block', { hasText: 'Dark Elf' }).first().locator('.series-row .series-strip').count() === 1 &&
      await page.locator('.series-block', { hasText: 'Dark Elf' }).first().locator('.series-sub').count() === 1);
    await ctx.close(); }

  { const { ctx, page, errors: e } = await open(browser, { width: 390, height: 844 }, true); errors.push(...e);
    await pickView(page, 'series'); await page.waitForTimeout(200);
    await page.locator('.series-block', { hasText: 'Big Verse' }).first().locator('.series-row').click(); await page.waitForTimeout(250);
    check('the phone sheet groups volumes under sub-series headings', await page.locator('#seriesBody .series-sub').count() === 3);
    if (SHOT) await page.screenshot({ path: SHOT + '-phone.png' });
    const mistSheet = norm(await page.locator('#seriesBody .series-sub').nth(1).innerText());
    check('the sheet lists the sub-series gap as a row with no "Add" button', /#3 Not in your library/.test(mistSheet) && await page.locator('#seriesBody .series-sub').nth(1).locator('[data-series-add]').count() === 0, mistSheet);
    check('the sheet shows sub-series numbers on the books', /#4 Alloy/.test(mistSheet), mistSheet);
    await ctx.close(); }

  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
  finish();
})().catch(crash);
