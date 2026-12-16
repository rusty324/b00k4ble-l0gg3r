// An omnibus whose whole-book stories name a sub-series (core.js storyPlace,
// subseriesParents, wholeStoryNumbers): The Horus Heresy books are filed as
// Warhammer 40,000 > The Horus Heresy #N, and an omnibus filed there with no
// number holds #16–20 as stories "The Horus Heresy #16"… It must fill the
// sub-series (strip, gaps, chips, phone sheet, detail panel) and must not make
// a phantom top-level "The Horus Heresy" series missing #1–15.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const bk = (n, title, extra = {}) => ({ id: 1700000000000 + n, title, author: 'Various', status: 'want', copies: [{ id: 'c', format: 'ebook' }], ...extra });
const BOOKS = [];
for (let i = 1; i <= 15; i++) if (i !== 7) BOOKS.push(bk(i, 'Heresy ' + i, { series: 'Warhammer 40,000', subseries: 'The Horus Heresy #' + i }));
BOOKS.push(bk(50, 'The Horus Heresy: Volume Four', { series: 'Warhammer 40,000', subseries: 'The Horus Heresy',
  stories: [16, 17, 18, 19, 20].map(n => ({ title: 'Story ' + n, series: 'The Horus Heresy #' + n, book: true }))
    .concat([{ title: 'A short one', series: 'The Horus Heresy #21' }]) }));
// A top-level series still works as before: Saga #1 owned, #3 inside an omnibus.
BOOKS.push(bk(60, 'Saga One', { series: 'Saga #1' }));
BOOKS.push(bk(61, 'Saga Box', { series: 'Saga', stories: [{ title: 'Saga Three', series: 'Saga #3', book: true }] }));
const ANTH = 1700000000050;

async function open(browser, opts) {
  const ctx = await browser.newContext(opts);
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(b => {
    localStorage.setItem('myLibrary', JSON.stringify(b)); localStorage.setItem('mediaLibrary', '[]');
    localStorage.setItem('videoGames', '[]'); localStorage.setItem('bookWishlist', '[]');
    localStorage.setItem('activeTab', 'books'); localStorage.setItem('viewMode', 'series');
  }, BOOKS);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(800);
  return { page, errors };
}
const txt = s => s.replace(/\s+/g, ' ');

(async () => {
  const browser = await launch();
  const { page, errors } = await open(browser, { viewport: { width: 1200, height: 900 } });

  // ── 1. The model ───────────────────────────────────────────────────
  const place = await page.evaluate(() => [storyPlace({ series: 'The Horus Heresy #17' }), storyPlace({ series: 'Saga #3' }), storyPlace({ title: 'x' }),
    { wh: seriesKey('Warhammer 40,000'), hh: seriesKey('The Horus Heresy'), saga: seriesKey('Saga') }]);
  const K = place[3];
  check('a story naming a sub-series is placed in it, under its parent series',
    J(place[0]) === J({ top: K.wh, sub: K.hh, number: '17' }), J(place[0]));
  check('a story naming a series stays in that series; one with none has no place',
    place[1].sub === '' && place[1].top === K.saga && place[2] === null, J(place));
  const status = await page.evaluate(() => seriesStatus().map(s => ({ name: s.name, have: s.have, missing: s.missing })));
  check('no phantom top-level "The Horus Heresy" series missing #1–15', !status.some(s => /horus/i.test(s.name)), J(status));
  check('a top-level omnibus still fills its series (Saga #3 owned, #2 missing)',
    J(status.find(s => s.name === 'Saga')) === J({ name: 'Saga', have: [1, 3], missing: [2] }), J(status));
  const gapFact = await page.evaluate(id => { openDetail('books', id); const t = document.getElementById('detailBody').innerText; closeDetail(); return t; }, ANTH);
  check('the omnibus\'s detail sheet no longer says it is missing #1–15', !/Missing #1/.test(gapFact), txt(gapFact));

  // ── 2. The series row (desktop) ────────────────────────────────────
  await page.evaluate(() => toggleSeries(seriesKey('Warhammer 40,000'))); await page.waitForTimeout(200);
  const sub = page.locator('.series-block .series-sub', { hasText: 'The Horus Heresy' });
  const subText = txt(await sub.innerText());
  check('the sub-series counts #16–20 as owned: #1–20 with only #7 missing', /#1–20 · 1 gap/.test(subText) && /Missing #7\b/.test(subText) && !/Missing #7–/.test(subText), subText);
  check('…and the strip says so', /Owned numbers 1 to 20, missing 7$/.test(await sub.locator('.series-strip').getAttribute('aria-label')));
  const chip = sub.locator('.vol-chip', { hasText: 'Volume Four' });
  check('the omnibus\'s chip reads 16–20 and is a numbered volume, not a dashed "other"',
    (await chip.locator('.vol-n').innerText()) === '16–20' && !(await chip.getAttribute('class')).includes('vol-other') && !/\+1 other/.test(subText), await chip.getAttribute('class'));
  const order = await sub.locator('.vol-chip .vol-n').allInnerTexts();
  check('…sorted after #15', order[order.length - 1] === '16–20' && order[order.length - 2] === '15', J(order));

  // ── 3. The detail sheet's series panel ─────────────────────────────
  await page.evaluate(id => openDetail('books', id), ANTH);
  const panel = page.locator('#detailBody .detail-series');
  check('the detail panel shows the omnibus as 16–20', (await panel.locator('.vol-chip.is-current .vol-n').innerText()) === '16–20');
  await page.evaluate(() => closeDetail());
  check('no page errors (desktop)', errors.length === 0, errors.slice(0, 3).join(' | '));

  // ── 4. The phone sheet ─────────────────────────────────────────────
  const ph = await open(browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ph.page.evaluate(() => openSeriesSheet(seriesKey('Warhammer 40,000')));
  const sheet = txt(await ph.page.locator('#seriesBody').innerText());
  check('the phone sheet lists #16–20 as the omnibus\'s books', /#16 Story 16 In The Horus Heresy: Volume Four/.test(sheet) && /#20 Story 20 In The Horus Heresy: Volume Four/.test(sheet), sheet);
  check('…with #7 the only gap, and no extra row for the omnibus itself',
    (sheet.match(/Not in your library/g) || []).length === 1 && /#7 Not in your library/.test(sheet) && !/Companion work/.test(sheet), sheet);
  check('…and a story that is not a whole book (#21) is not a volume', !/#21/.test(sheet));
  await ph.page.evaluate(() => { closeSeriesSheet(); openSeriesSheet(seriesKey('Saga')); });
  const saga = txt(await ph.page.locator('#seriesBody').innerText());
  check('a top-level omnibus with no number: its book is a row, and the box itself is not repeated',
    /#3 Saga Three In Saga Box/.test(saga) && /#2 Not in your library/.test(saga) && !/Saga Box Companion work/.test(saga), saga);
  check('no page errors (phone)', ph.errors.length === 0, ph.errors.slice(0, 3).join(' | '));

  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
