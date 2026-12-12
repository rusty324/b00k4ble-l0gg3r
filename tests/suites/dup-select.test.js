// Find duplicates: tick several entries, take everything between two ticks
// (Shift-click or Select between), then Merge / Not duplicates / Delete them.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const bk = (id, title, author, extra = {}) => ({ id, title, author, status: 'want', formats: ['ebook'], ...extra });
const BOOKS = [
  bk(1700000000001, 'Dune', 'Frank Herbert'), bk(1700000000002, 'dune', 'Frank Herbert'),
  bk(1700000000003, 'Emma', 'Jane Austen'), bk(1700000000004, 'Emma', 'Jane Austen'),
  bk(1700000000005, 'Ubik', 'Philip K. Dick'), bk(1700000000006, 'Ubik', 'Philip K. Dick'),
  bk(1700000000007, 'Zorba', 'Nikos Kazantzakis'), bk(1700000000008, 'Zorba', 'Nikos Kazantzakis'),
];

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 900, height: 900 } });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort());
  const page = await ctx.newPage(); page.setDefaultTimeout(5000); const errors = []; page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => d.accept());
  await page.addInitScript(b => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify(b)); localStorage.setItem('mediaLibrary', '[]');
    localStorage.setItem('videoGames', '[]'); localStorage.setItem('bookWishlist', '[]');
  }, BOOKS);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(700);
  const open = async () => { await page.evaluate(() => openDuplicates()); await page.waitForTimeout(150); };
  const ticked = () => page.evaluate(() => [...document.querySelectorAll('.dup-check:checked')].map(c => Number(c.dataset.id) % 100));
  const count = () => page.innerText('#dupCount');
  const row = n => page.locator(`.dup-check[data-id="${1700000000000 + n}"]`);

  await open();
  check('every entry has a tick box', await page.locator('.dup-check').count() === 8);
  check('nothing is selected at first; Merge/Delete are off', await count() === '0 selected' &&
    await page.locator('#dupMergeSel').isDisabled() && await page.locator('#dupDelSel').isDisabled());

  // ── range ──
  await row(2).click();
  await row(7).click({ modifiers: ['Shift'] });
  check('Shift-click ticks everything listed between, across groups', JSON.stringify(await ticked()) === '[2,3,4,5,6,7]', JSON.stringify(await ticked()));
  check('…and says how many', await count() === '6 selected');
  await page.evaluate(() => dupSelectAll(false));
  check('Clear unticks all', (await ticked()).length === 0);
  await row(1).click(); await row(6).click();
  await page.click('button:text-is("Select between")');
  check('Select between fills from the first tick to the last', JSON.stringify(await ticked()) === '[1,2,3,4,5,6]', JSON.stringify(await ticked()));

  // ── one group: the usual dialog ──
  await page.evaluate(() => dupSelectAll(false));
  await row(1).click(); await row(2).click();
  await page.click('#dupMergeSel'); await page.waitForTimeout(200);
  check('one ticked group opens the merge dialog', /Merge into one title/.test(await page.innerText('#dupesBody')));
  await page.click('#dupesBody .btn-primary:text-is("Merge")'); await page.waitForTimeout(300);
  check('Dune is merged to one entry', await page.evaluate(() => books.filter(b => /dune/i.test(b.title)).length) === 1);
  check('the list is back, selection cleared', await page.locator('.dup-check').count() === 6 && await count() === '0 selected');

  // ── several groups: Merge selected in one go ──
  await row(3).click(); await row(8).click({ modifiers: ['Shift'] });
  await page.click('#dupMergeSel'); await page.waitForTimeout(300);
  check('three groups merged at once', await page.evaluate(() => books.map(b => b.title).sort().join()) === 'Dune,Emma,Ubik,Zorba',
    await page.evaluate(() => books.map(b => b.title).join()));
  check('no duplicates remain', /No duplicates found/.test(await page.innerText('#dupesBody')));
  check('each merge is undoable', await page.evaluate(() => _undo.length) === 4);

  // ── Not duplicates + Delete ──
  await page.evaluate(() => { books = [
    { id: 11, title: 'Emma', author: 'A', status: 'want', formats: ['ebook'] }, { id: 12, title: 'Emma', author: 'A', status: 'want', formats: ['ebook'] },
    { id: 13, title: 'Ubik', author: 'B', status: 'want', formats: ['ebook'] }, { id: 14, title: 'Ubik', author: 'B', status: 'want', formats: ['ebook'] }]; });
  await open();
  await page.locator('.dup-check[data-id="11"]').click(); await page.locator('.dup-check[data-id="12"]').click();
  await page.click('#dupNotSel'); await page.waitForTimeout(200);
  check('Not duplicates on the ticked pair removes just that group', await page.locator('.dup-check').count() === 2);
  await page.locator('.dup-check[data-id="14"]').click();
  await page.click('#dupDelSel'); await page.waitForTimeout(300);
  check('Delete selected removes the ticked entry', await page.evaluate(() => books.map(b => b.id).join()) === '11,12,13');
  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
