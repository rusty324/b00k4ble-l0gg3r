// An edit form's header names what it edits ("Edit book – Dune"), so the
// Copies, Status and More tabs, which hide the title field, still say which
// item is open (setEditHeader in js/app/modals.js). Add forms keep a plain
// header, and the name is text, never HTML.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();

const SLIME = 'Slime Vol. 07: Commander in Grief';

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, formTabs: true });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route(/openlibrary\.org|themoviedb/, r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(t => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify([
      { id: 1700000000001, title: t, author: 'Fuse', copies: [{ format: 'ebook' }] },
      { id: 1700000000002, title: '<img src=x onerror="window.pwned=1">', author: 'X', copies: [{ format: 'ebook' }] },
    ]));
    localStorage.setItem('mediaLibrary', JSON.stringify([{ id: 1700000000101, title: 'Arrival', type: 'movie' }]));
    localStorage.setItem('videoGames', JSON.stringify([{ id: 1700000000201, title: 'Hades', platforms: ['PC'] }]));
    localStorage.setItem('bookWishlist', '[]');
    localStorage.setItem('activeTab', 'books'); localStorage.setItem('viewMode', 'card');
  }, SLIME);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(800);
  const head = id => page.evaluate(i => document.getElementById(i).textContent, id);
  const vis = sel => page.locator(sel).first().isVisible();

  await page.evaluate(() => openEditModal(1700000000001)); await page.waitForSelector('#modal.open');
  check('the Edit book header names the book', await head('modalTitle') === 'Edit book – ' + SLIME, await head('modalTitle'));
  await page.click('#modal .form-tab[data-tab="copies"]');
  check('…and still does on Copies, where the title field is hidden',
    !(await vis('#f-title')) && await vis('#modalTitle .modal-title-name') && (await head('modalTitle')).endsWith(SLIME));
  await page.evaluate(() => closeModal());

  await page.click('#addBtn'); await page.waitForSelector('#modal.open');
  check('the Add form keeps a plain header', await head('modalTitle') === 'Add a book' && !(await page.$('#modalTitle .modal-title-name')));
  await page.evaluate(() => closeModal());

  await page.evaluate(() => openEditModal(1700000000002)); await page.waitForTimeout(150);
  check('a title is shown as text, never as HTML',
    await page.evaluate(() => !document.querySelector('#modalTitle img') && !window.pwned) && (await head('modalTitle')).includes('<img'));
  await page.evaluate(() => closeModal());

  await page.evaluate(() => { switchTab('media'); openMediaModal(1700000000101); }); await page.waitForTimeout(150);
  check('the movie/TV edit header names the title too', await head('mediaModalTitle') === 'Edit title – Arrival', await head('mediaModalTitle'));
  await page.evaluate(() => { closeMediaModal(); openMediaModal(null); });
  check('…and its Add header stays plain', await head('mediaModalTitle') === 'Add title');
  await page.evaluate(() => { closeMediaModal(); switchTab('games'); openGameModal(1700000000201); }); await page.waitForTimeout(150);
  check('the game edit header names the game', await head('gameModalTitle') === 'Edit game – Hades', await head('gameModalTitle'));
  await page.evaluate(() => { closeGameModal(); openGameModal(null); });
  check('…and its Add header stays plain', await head('gameModalTitle') === 'Add game');

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
