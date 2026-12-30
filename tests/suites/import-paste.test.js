// ⋯ → Import opens a dialog that takes a chosen file or pasted JSON text
// (openImportModal in js/app/app-init.js). Both go through the same import,
// into the active tab's list.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route(/openlibrary\.org|themoviedb/, r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify([{ id: 1700000000001, title: 'Dune', author: 'Frank Herbert' }]));
    localStorage.setItem('mediaLibrary', '[]'); localStorage.setItem('videoGames', '[]'); localStorage.setItem('bookWishlist', '[]');
    localStorage.setItem('activeTab', 'books'); localStorage.setItem('viewMode', 'card');
  });
  let accept = true; let dialogs = [];
  page.on('dialog', d => { dialogs.push(d.message()); accept ? d.accept() : d.dismiss(); });
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(800);

  const isOpen = () => page.evaluate(() => document.getElementById('importModal').classList.contains('open'));
  const openDialog = async () => { await page.click('#settingsBtn'); await page.click('#settingsImportBtn'); await page.waitForSelector('#importModal.open'); };
  const paste = async text => { dialogs = []; await page.fill('#importText', text); await page.click('#importTextBtn'); await page.waitForTimeout(250); };
  const status = () => page.innerText('#importTextStatus');
  const titles = () => page.evaluate(() => books.map(b => b.title).join());
  const EMMA = { id: 1700000000002, title: 'Emma', author: 'Jane Austen' };

  await openDialog();
  check('the menu item opens a dialog named for the list', await page.innerText('#importTitle') === 'Import library');
  check('the dialog fits a phone', await page.evaluate(() => {
    const r = document.querySelector('#importModal .modal').getBoundingClientRect();
    return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }));

  await paste('   ');
  check('nothing pasted: it says so', /Paste the JSON/.test(await status()) && dialogs.length === 0);
  await paste('[{"title": "Em');
  check('cut-off text: the error shows in the dialog, and the text stays',
    /Failed to import/.test(await status()) && await isOpen() && await page.inputValue('#importText') === '[{"title": "Em' && dialogs.length === 0, await status());
  await paste('{"title":"Emma"}');
  check('JSON that is not a list is refused', /items/.test(await status()) && await titles() === 'Dune', await status());

  accept = false;
  await paste(JSON.stringify([EMMA]));
  check('declining the confirm imports nothing and keeps the dialog and text',
    dialogs.length === 1 && await titles() === 'Dune' && await isOpen() && (await page.inputValue('#importText')).includes('Emma') && await status() === '');
  accept = true;
  await paste('\n' + JSON.stringify([{ id: 1700000000001, title: 'Dune' }, EMMA], null, 2) + '\n');
  check('a pasted array imports, skipping duplicates', await titles() === 'Dune,Emma' && /1 new book \(1 duplicate skipped\)/.test(dialogs[1] || ''), dialogs.join(' | '));
  check('…is saved, and closes the dialog', !(await isOpen()) && await page.evaluate(() => localStorage.getItem('myLibrary').includes('Emma')));

  await openDialog();
  check('reopening starts empty', await page.inputValue('#importText') === '');
  await paste(JSON.stringify({ lastUpdatedOn: null, items: [{ id: 1700000000003, title: 'Ulysses', author: 'James Joyce' }] }));
  check('pasted text of a current export imports', await titles() === 'Dune,Emma,Ulysses', await titles());

  await openDialog();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#importFileBtn')]);
  await chooser.setFiles({ name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify([{ id: 1700000000004, title: 'Persuasion', author: 'Jane Austen' }])) });
  await page.waitForTimeout(400);
  check('Choose a file opens the picker, imports the file and closes the dialog', await titles() === 'Dune,Emma,Ulysses,Persuasion' && !(await isOpen()), await titles());

  await openDialog(); await page.keyboard.press('Escape');
  check('Escape closes it', !(await isOpen()));
  await openDialog(); await page.click('#importModal', { position: { x: 5, y: 5 } });
  check('a tap outside closes it', !(await isOpen()));

  for (const [tab, title, list, rec] of [
    ['media', 'Import movies & TV', 'mediaLibrary', { id: 1700000000101, title: 'Arrival', type: 'movie' }],
    ['games', 'Import games', 'videoGames', { id: 1700000000201, title: 'Hades', platforms: ['PC'] }],
    ['wishlist', 'Import wishlist', 'bookWishlist', { id: 1700000000301, title: 'Piranesi', type: 'book' }],
  ]) {
    await page.evaluate(t => switchTab(t), tab);
    await openDialog();
    const heading = await page.innerText('#importTitle');
    await paste(JSON.stringify([rec]));
    const got = await page.evaluate(l => ({ mediaLibrary, videoGames, bookWishlist })[l].map(r => r.title).join(), list);
    check(`${tab}: named in the title, and pasted text lands in its list`, heading === title && got === rec.title, `${heading} / ${got}`);
  }
  check('books were left alone by the other tabs', await titles() === 'Dune,Emma,Ulysses,Persuasion');
  check('no page errors', errors.length === 0, errors.join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
