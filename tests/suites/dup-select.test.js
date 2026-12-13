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
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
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
  const ticked = () => page.evaluate(() => [...document.querySelectorAll('.dup-check')].map((c, i) => (c.checked ? i : -1)).filter(i => i >= 0));
  const count = () => page.innerText('#dupCount');
  const grp = i => page.locator('.dup-check').nth(i);
  const titles = () => page.evaluate(() => books.map(b => b.title).sort().join());

  await open();
  check('each group of duplicates has a tick box, entries do not', await page.locator('.dup-check').count() === 4 && await page.locator('.dup-row input').count() === 0);
  check('nothing ticked at first; Merge, Not duplicates and Select between are off', await count() === '0 groups selected' &&
    await page.locator('#dupMergeSel').isDisabled() && await page.locator('#dupNotSel').isDisabled() && await page.locator('#dupBetween').isDisabled());
  const w = await page.locator('#dupMergeSel').boundingBox();
  check('the Merge selected button keeps its full width on a phone', w.width > 80, JSON.stringify(w));

  // ── range ──
  await grp(0).click();
  await grp(2).click({ modifiers: ['Shift'] });
  check('Shift-click ticks every group listed between', JSON.stringify(await ticked()) === '[0,1,2]', JSON.stringify(await ticked()));
  check('…and says how many', await count() === '3 groups selected');
  await page.click('#dupAll'); check('Select all ticks the rest', (await ticked()).length === 4);
  await page.click('#dupAll'); check('…then Clear unticks all', (await ticked()).length === 0);
  await grp(1).click(); await grp(3).click();
  await page.click('#dupBetween');
  check('Select between fills from the first tick to the last', JSON.stringify(await ticked()) === '[1,2,3]', JSON.stringify(await ticked()));

  // ── one group: the usual dialog ──
  await page.click('#dupAll'); await page.click('#dupAll');
  await grp(0).click();
  await page.click('#dupMergeSel'); await page.waitForTimeout(200);
  check('one ticked group opens the merge dialog', /Merge into one title/.test(await page.innerText('#dupesBody')));
  await page.click('#dupesBody .btn-primary:text-is("Merge")'); await page.waitForTimeout(300);
  check('that group is merged', await page.evaluate(() => books.length) === 7);
  check('the list is back, selection cleared', await page.locator('.dup-check').count() === 3 && await count() === '0 groups selected');

  // ── several groups at once ──
  await grp(0).click(); await grp(2).click({ modifiers: ['Shift'] });
  await page.click('#dupMergeSel'); await page.waitForTimeout(300);
  check('every ticked group merged in one go', await titles() === 'Dune,Emma,Ubik,Zorba', await titles());
  check('no duplicates remain', /No duplicates found/.test(await page.innerText('#dupesBody')));
  check('each merge is undoable', await page.evaluate(() => _undo.length) === 4);

  // ── Not duplicates ──
  await page.evaluate(() => { books = [
    { id: 11, title: 'Emma', author: 'A', status: 'want', formats: ['ebook'] }, { id: 12, title: 'Emma', author: 'A', status: 'want', formats: ['ebook'] },
    { id: 13, title: 'Ubik', author: 'B', status: 'want', formats: ['ebook'] }, { id: 14, title: 'Ubik', author: 'B', status: 'want', formats: ['ebook'] }]; });
  await open();
  await grp(0).click();
  await page.click('#dupNotSel'); await page.waitForTimeout(200);
  check('Not duplicates on a ticked group removes just that group', await page.locator('.dup-check').count() === 1 && await page.evaluate(() => books.length) === 4);
  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
