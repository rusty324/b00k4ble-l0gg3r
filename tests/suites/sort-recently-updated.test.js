// "Recently updated" sort, on every tab. A record's update time is its newest
// per-field edit stamp (`fieldStamps`, js/app/state.js stampChanges), else when
// it was added (a time-like id), else unknown (sorted last). Cover discovery
// and a sync that only agrees must not move anything; an edit, here or arriving
// from another device, must.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;

const T = 1700000000000;   // 2023-11-14
const bk = (id, title) => ({ id, title, author: 'X', status: 'want', formats: ['ebook'] });
// Added in order A, B, C, D; then B edited later than everything; 7 is an
// imported id that is not a time.
const BOOKS = [bk(T + 1, 'Alpha'), bk(T + 2, 'Bravo'), bk(T + 3, 'Charlie'), bk(T + 4, 'Delta'), bk(7, 'Imported')];
const STAMPS = { books: { [T + 2]: { rating: T + 5000, title: T + 100 } } };
const MEDIA = [{ id: T + 1, title: 'M-old', type: 'movie', status: 'want' }, { id: T + 2, title: 'M-new', type: 'movie', status: 'want' }];
const GAMES = [{ id: T + 1, title: 'G-old', platform: 'pc', status: 'want' }, { id: T + 2, title: 'G-new', platform: 'pc', status: 'want' }];
const WISH = [{ id: T + 1, title: 'W-old', type: 'book' }, { id: T + 2, title: 'W-new', type: 'book' }];

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, locale: 'en-US' });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route('**/openlibrary.org/**', r => r.abort());
  await ctx.route('**/googleapis.com/**', r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => d.accept());
  await page.addInitScript(([b, st, m, g, w]) => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify(b));
    localStorage.setItem('fieldStamps', JSON.stringify(st));
    localStorage.setItem('mediaLibrary', JSON.stringify(m));
    localStorage.setItem('videoGames', JSON.stringify(g));
    localStorage.setItem('bookWishlist', JSON.stringify(w));
    localStorage.setItem('activeTab', 'books'); localStorage.setItem('viewMode', 'card');
  }, [BOOKS, STAMPS, MEDIA, GAMES, WISH]);
  const open = async () => { await page.goto(BASE + '/index.html'); await page.waitForTimeout(600); };
  const titles = () => page.$$eval('#booksGrid .book-title', els => els.map(e => e.textContent.trim()));
  await open();

  check('books offer "Recently updated"', await page.evaluate(() =>
    [...document.querySelectorAll('#sortSelect option')].some(o => o.value === 'updated-desc' && o.textContent === 'Recently updated')));
  await page.selectOption('#sortSelect', 'updated-desc'); await page.waitForTimeout(200);
  check('edited record first, then by when added, unknown times last',
    J(await titles()) === J(['Bravo', 'Delta', 'Charlie', 'Alpha', 'Imported']), J(await titles()));

  // An edit made here moves the record to the top.
  await page.evaluate(id => { books.find(b => b.id === id).rating = 4; save(); render(); }, T + 1);
  await page.waitForTimeout(200);
  check('an edit here moves it to the top', (await titles())[0] === 'Alpha', J(await titles()));
  check('and stamps only the field that changed', await page.evaluate(id =>
    JSON.stringify(Object.keys(JSON.parse(localStorage.getItem('fieldStamps')).books[id])) === '["rating"]', T + 1));

  // Background cover discovery saves without stamping.
  const stampsBefore = await page.evaluate(() => localStorage.getItem('fieldStamps'));
  await page.evaluate(id => { books.find(b => b.id === id).cover = 'https://example.com/c.jpg'; saveLocal(); render(); }, T + 3);
  await page.waitForTimeout(200);
  check('cover discovery does not move a record', (await titles())[1] === 'Bravo' && (await titles()).indexOf('Charlie') === 3, J(await titles()));
  check('cover discovery writes no stamp', await page.evaluate(() => localStorage.getItem('fieldStamps')) === stampsBefore);
  // ...and the next real edit to another book does not sweep it in.
  await page.evaluate(id => { books.find(b => b.id === id).rating = 2; save(); }, T + 4);
  check('a later edit elsewhere does not stamp the discovered cover', await page.evaluate(id =>
    !JSON.parse(localStorage.getItem('fieldStamps')).books[id], T + 3));

  // A sync that brings the same records changes nothing.
  const before = await page.evaluate(() => [localStorage.getItem('fieldStamps')]);
  await page.evaluate(() => {
    const st = JSON.parse(localStorage.getItem('fieldStamps')).books;
    const recs = JSON.parse(localStorage.getItem('myLibrary')).map(r => st[r.id] ? { ...r, _ts: st[r.id] } : r);
    applySyncedData('books', recs); render();
  });
  await page.waitForTimeout(200);
  check('a sync that agrees leaves stamps alone', await page.evaluate(() => localStorage.getItem('fieldStamps')) === before[0]);
  const orderNow = await titles();

  // Another device's edit, arriving with its stamp, moves that record up.
  await page.evaluate(id => {
    const recs = JSON.parse(localStorage.getItem('myLibrary')).map(r => r.id === id ? { ...r, rating: 5, _ts: { rating: Date.now() + 1000 } } : r);
    applySyncedData('books', recs); render();
  }, T + 3);
  await page.waitForTimeout(200);
  check('an edit from another device moves it to the top', (await titles())[0] === 'Charlie', J(orderNow) + ' -> ' + J(await titles()));

  // Remembered across a reload.
  await open();
  check('the choice is remembered', await page.evaluate(() => document.getElementById('sortSelect').value) === 'updated-desc');
  check('and applied after a reload', (await titles())[0] === 'Charlie', J(await titles()));

  // Movies, games and wishlist.
  const tabOrder = async (tab, set) => {
    await page.evaluate(t => switchTab(t), tab); await page.waitForTimeout(250);
    const hasOpt = await page.evaluate(() => [...document.querySelectorAll('.sort-select option')].some(o => o.value === 'updated-desc' && o.textContent === 'Recently updated'));
    await page.evaluate(s => window[s]('updated-desc'), set); await page.waitForTimeout(200);
    const shown = () => page.evaluate(() => [...document.querySelectorAll('.book-title, .book-row-title')].filter(e => e.offsetParent).map(e => e.textContent.trim()));
    const a = await shown();
    // Edit the older one: it moves to the top.
    await page.evaluate(t => {
      const [arr, saveIt] = { media: [mediaLibrary, saveMedia], games: [videoGames, saveGames], wishlist: [bookWishlist, saveWishlist] }[t];
      arr.find(r => r.title.endsWith('-old')).notes = 'edited'; saveIt();
    }, tab);
    await page.evaluate(s => window[s]('updated-desc'), set); await page.waitForTimeout(200);
    return { hasOpt, a, b: await shown() };
  };
  for (const [tab, set, p] of [['media', 'setMediaSort', 'M'], ['games', 'setGameSort', 'G'], ['wishlist', 'setWishlistSort', 'W']]) {
    const r = await tabOrder(tab, set);
    check(`${tab}: offers the sort`, r.hasOpt);
    check(`${tab}: newest added first before any edit`, r.a[0] === `${p}-new`, J(r.a));
    check(`${tab}: an edit moves it to the top`, r.b[0] === `${p}-old`, J(r.b));
  }

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
