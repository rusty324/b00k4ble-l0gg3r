// A page left open notices a newer deploy (js/app/update-check.js): any of the
// app's own files changing shows "A new version is available" with Reload;
// nothing changing, or being offline, shows nothing.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route(/openlibrary\.org/, r => r.abort());
  let deployed = false, offline = false;
  await ctx.route('**/js/app/merge.js', async r => {
    if (offline) return r.abort();
    const res = await r.fetch(); const body = await res.text();
    r.fulfill({ response: res, body: deployed ? body + '\n// new deploy' : body });
  });
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    for (const k of ['myLibrary', 'mediaLibrary', 'videoGames', 'bookWishlist']) localStorage.setItem(k, '[]');
  });
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(1200);
  const banner = () => page.locator('#updateBanner').count();

  check('nothing changed: a check finds nothing', await page.evaluate(() => checkForUpdate(true)) === false && await banner() === 0);
  offline = true;
  check('offline: a check does nothing', await page.evaluate(() => checkForUpdate(true)) === false && await banner() === 0);
  offline = false; deployed = true;
  check('one file changed: the banner appears', await page.evaluate(() => checkForUpdate(true)) === true && await banner() === 1);
  check('…with a Reload button', await page.locator('#updateBanner button', { hasText: 'Reload' }).count() === 1);
  check('…it sits inside the screen', await page.locator('#updateBanner').evaluate(el => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }));
  check('…and only once', await page.evaluate(() => checkForUpdate(true)) === false && await banner() === 1);
  await page.click('#updateBanner .update-dismiss');
  check('✕ dismisses it', await banner() === 0);
  await page.evaluate(() => showUpdateBanner.call(null)); // already shown once: no second banner
  check('dismissed stays dismissed', await banner() === 0);

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
