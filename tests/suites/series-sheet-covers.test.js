// The phone Series sheet shows each book's cover in its row: a stored cover
// (link or "repo:" file) at once, a missing one fetched by the cover loader
// as the row comes into view, and a colored tile only when there is none.
// Before this, every row was a colored tile even when the book had a cover.
const { launch, BASE, reporter, pickView } = require('../lib');
const { check, finish, crash } = reporter();

// 1x1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
let nextId = 1700000000001;
const bk = (title, series, extra = {}) => ({ id: nextId++, title, author: 'Ann Writer', status: 'want', formats: ['ebook'], series, ...extra });
const BOOKS = [
  bk('First Light', 'Cover Saga #1', { coverUrl: 'https://covers.example.test/first.png' }),
  bk('Second Light', 'Cover Saga #2'),                       // no cover stored: the loader finds one
  bk('Third Light', 'Cover Saga #3'),                        // no cover anywhere: stays a tile
  bk('Sub One', 'Split Verse', { subseries: 'Part A #1', coverUrl: 'https://covers.example.test/sub.png' }),
];

(async () => {
  const browser = await launch();
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
    await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route('**/googleapis.com/**', r => r.abort());
    await ctx.route('https://covers.example.test/**', r => r.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
    const searched = [];
    await ctx.route('**/openlibrary.org/search.json**', r => {
      const t = new URL(r.request().url()).searchParams.get('title');
      searched.push(t);
      r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ docs: t === 'Second Light' ? [{ cover_i: 42 }] : [] }) });
    });
    await ctx.route('**/covers.openlibrary.org/**', r => r.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
    const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(b => {
      if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
      localStorage.setItem('myLibrary', JSON.stringify(b)); localStorage.setItem('mediaLibrary', '[]');
      localStorage.setItem('videoGames', '[]'); localStorage.setItem('bookWishlist', '[]');
      localStorage.setItem('activeTab', 'books'); localStorage.setItem('viewMode', 'card');
    }, BOOKS);
    await page.goto(BASE + '/index.html'); await page.waitForTimeout(700);
    await pickView(page, 'series'); await page.waitForTimeout(200);

    await page.locator('.series-block', { hasText: 'Cover Saga' }).first().locator('.series-row').click();
    await page.waitForTimeout(150);
    const row = t => page.locator('#seriesBody .vol-row', { hasText: t }).first();
    const tile = async t => row(t).locator('.vol-row-tile').evaluate(el => ({ tag: el.tagName, src: el.getAttribute('src') || '', w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height, fit: getComputedStyle(el).objectFit }));
    const first = await tile('First Light');
    check('a book with a stored cover shows it in its sheet row', first.tag === 'IMG' && /first\.png/.test(first.src), JSON.stringify(first));
    check('the cover keeps the row tile\'s size and is cropped, not squashed', Math.round(first.w) === 34 && Math.round(first.h) === 50 && first.fit === 'cover', JSON.stringify(first));
    await page.waitForFunction(() => [...document.querySelectorAll('#seriesBody .vol-row')].some(r => /Second Light/.test(r.textContent) && r.querySelector('img.vol-row-tile')), null, { timeout: 3000 }).catch(() => {});
    const second = await tile('Second Light');
    check('a row without a stored cover gets one from the cover loader', second.tag === 'IMG' && /covers\.openlibrary\.org\/b\/id\/42/.test(second.src), JSON.stringify(second) + ' searched=' + JSON.stringify(searched));
    check('the found cover keeps the row tile\'s size', Math.round(second.w) === 34 && Math.round(second.h) === 50, JSON.stringify(second));
    const third = await tile('Third Light');
    check('a book with no cover anywhere stays a colored tile', third.tag === 'SPAN', JSON.stringify(third));
    await page.keyboard.press('Escape'); await page.waitForTimeout(150);

    await page.locator('.series-block', { hasText: 'Split Verse' }).first().locator('.series-row').click();
    await page.waitForTimeout(150);
    const sub = await tile('Sub One');
    check('rows under a sub-series heading show covers too', sub.tag === 'IMG' && /sub\.png/.test(sub.src), JSON.stringify(sub));

    check('no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  } catch (e) { await browser.close(); throw e; }
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
