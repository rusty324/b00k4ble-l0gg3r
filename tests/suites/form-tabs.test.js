// The Add/Edit forms in tabs (js/app/form-tabs.js): Details, Copies, Status,
// More, All. Which fields each holds, that a form opens on Details, that All
// is remembered, and that a Save stopped by a field in another tab shows it.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, formTabs: true });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route(/openlibrary\.org|themoviedb/, r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify([{ id: 1700000000001, title: 'Dune', author: 'Frank Herbert', copies: [{ format: 'ebook' }] }]));
    for (const k of ['mediaLibrary', 'videoGames', 'bookWishlist']) localStorage.setItem(k, '[]');
    localStorage.setItem('activeTab', 'books'); localStorage.setItem('viewMode', 'card');
  });
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(800);
  const vis = sel => page.locator(sel).first().isVisible();
  const tab = (m, t) => page.click(`#${m} .form-tab[data-tab="${t}"]`);
  const selected = m => page.getAttribute(`#${m} .form-tab[aria-selected="true"]`, 'data-tab');

  // ── Books ──────────────────────────────────────────────────────────
  await page.click('#addBtn'); await page.waitForSelector('#modal.open');
  check('the book form has the five tabs', J(await page.locator('#modal .form-tab').allInnerTexts()) === J(['Details', 'Copies', 'Status', 'More', 'All']));
  check('it opens on Details: title, author, series, genre', await selected('modal') === 'details' &&
    await vis('#f-title') && await vis('#f-author') && await vis('#f-series') && await vis('#f-genre') && !(await vis('#f-notes')) && !(await vis('label[for="fmt-ebook"]')));
  await tab('modal', 'copies');
  check('Copies: the formats and copies', await vis('label[for="fmt-ebook"]') && await vis('#f-copies') && !(await vis('#f-title')));
  await tab('modal', 'status');
  check('Status: status and rating', await vis('label[for="st-read"]') && await vis('#modal .star-btn') && !(await vis('#f-copies')));
  await tab('modal', 'more');
  check('More: notes, cover, links', await vis('#f-notes') && await vis('#f-coverUrl') && !(await vis('#f-title')));
  // a save stopped by the title shows Details
  await page.click('button[onclick="saveBook()"]'); await page.waitForTimeout(150);
  check('Save with no title, from More, shows Details with the title focused', await selected('modal') === 'details' &&
    await page.evaluate(() => document.activeElement.id) === 'f-title');
  // …and one stopped by having no copy shows Copies
  await page.fill('#f-title', 'Nothing'); await tab('modal', 'copies');
  await page.click('label[for="fmt-physical"]'); await tab('modal', 'details');
  await page.click('button[onclick="saveBook()"]'); await page.waitForTimeout(150);
  check('Save with no copy, from Details, shows Copies and why', await selected('modal') === 'copies' && await vis('#fmt-error'));
  await page.evaluate(() => closeModal());
  await page.click('#addBtn'); await page.waitForSelector('#modal.open');
  check('opening again starts on Details', await selected('modal') === 'details');
  await page.evaluate(() => closeModal());

  // ── All is remembered ──────────────────────────────────────────────
  await page.evaluate(() => openEditModal(1700000000001));
  await tab('modal', 'all');
  check('All shows the whole form', await vis('#f-title') && await vis('#f-copies') && await vis('#f-notes'));
  await page.evaluate(() => closeModal());
  await page.evaluate(() => { switchTab('games'); openGameModal(null); }); await page.waitForTimeout(150);
  check('…and is remembered, in the other forms too', await selected('gameModal') === 'all' && await vis('#g-notes') && await vis('#g-title'));
  await tab('gameModal', 'details');
  await page.evaluate(() => closeGameModal());

  // ── Games ──────────────────────────────────────────────────────────
  await page.evaluate(() => openGameModal(null)); await page.waitForTimeout(150);
  check('choosing a tab again ends All: games open on Details', await selected('gameModal') === 'details');
  check('games Details: store link, title, year, series, genre', await vis('#g-links') && await vis('#g-title') && await vis('#g-year') && await vis('#g-series') && await vis('#g-genre') && !(await vis('#g-dlc')));
  await tab('gameModal', 'copies');
  check('games Copies: platforms and DLC', await vis('#g-platform-group') && await vis('#g-dlc'));
  await tab('gameModal', 'details'); await page.fill('#g-title', 'Hades');
  await page.click('button[onclick="saveGameItem()"]'); await page.waitForTimeout(150);
  check('a game saved with no copy shows Copies and why', await selected('gameModal') === 'copies' && await vis('#g-plat-error'));
  await page.evaluate(() => closeGameModal());

  // ── Movies & TV ────────────────────────────────────────────────────
  await page.evaluate(() => { switchTab('media'); openMediaModal(null); }); await page.waitForTimeout(150);
  check('films Details: title, type, year, series, genre', await vis('#m-title') && await vis('#m-year') && await vis('#m-series') && await vis('#m-genre') && !(await vis('#m-notes')));
  await tab('mediaModal', 'copies'); check('films Copies: the copies', await vis('#m-copies-title'));
  await tab('mediaModal', 'status'); check('films Status: status and rating', await vis('#mediaModal .star-btn') && !(await vis('#m-title')));
  await tab('mediaModal', 'more'); check('films More: notes, poster, links', await vis('#m-notes') && await vis('#m-posterUrl') && await vis('#m-links'));
  await page.evaluate(() => closeMediaModal());

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
