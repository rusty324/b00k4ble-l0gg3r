// A page holding an old library in memory must never shrink the repo: another
// tab (or Home Screen instance) refreshed storage and the shared sha behind
// its back, so its next save used to be checked against a sha that looked
// current and overwrote everything newer. Reconciling with storage before
// every save fixes that; the shrink guard is the backstop.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const b64 = s => Buffer.from(s).toString('base64');
const unb64 = s => Buffer.from(s, 'base64').toString('utf8');
const bk = (id, t) => ({ id, title: t, author: 'X', status: 'want', formats: ['ebook'] });
const all = [1, 2, 3, 4, 5, 6].map(i => bk(1700000000000 + i, 'B' + i));

const remote = {}; let shaN = 0; let puts = [];
const remoteTitles = () => JSON.parse(remote['data/books.json'].text).filter(r => !r.deleted).map(r => r.title).sort().join(',');
async function github(r) {
  const req = r.request();
  const m = new URL(req.url()).pathname.match(/^\/repos\/[^/]+\/[^/]+(?:\/contents\/(.+))?$/);
  if (m && !m[1]) return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  const path = decodeURIComponent(m[1]); const f = remote[path];
  if (req.method() === 'GET') return f
    ? r.fulfill({ status: 200, contentType: 'application/json', body: J({ sha: f.sha, content: b64(f.text) }) })
    : r.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"Not Found"}' });
  const body = JSON.parse(req.postData());
  if (f && body.sha !== f.sha) return r.fulfill({ status: 409, contentType: 'application/json', body: '{"message":"does not match"}' });
  puts.push(path);
  const sha = 's' + (++shaN); remote[path] = { sha, text: unb64(body.content) };
  return r.fulfill({ status: 201, contentType: 'application/json', body: J({ content: { sha } }) });
}
const titles = page => page.evaluate(() => books.map(b => b.title).sort().join(','));

(async () => {
  const browser = await launch();
  remote['data/books.json'] = { sha: 'r1', text: J(all.slice(0, 3)) };
  const ctx = await browser.newContext();
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('https://api.github.com/**', github);
  const A = await ctx.newPage(); const errors = []; A.on('pageerror', e => errors.push(e.message)); A.on('dialog', d => d.accept());
  await A.addInitScript(() => {
    if (localStorage.getItem('myLibrary')) return;
    localStorage.setItem('myLibrary', '[]');
    for (const k of ['mediaLibrary', 'bookWishlist', 'videoGames']) localStorage.setItem(k, '[]');
    localStorage.setItem('booklogger.datarepo', JSON.stringify({ owner: 'me', repo: 'data', branch: 'main' }));
    localStorage.setItem('booklogger.pat', 'x');
  });
  await A.goto(BASE + '/index.html'); await A.waitForTimeout(1500);
  check('page A starts with the three books', await titles(A) === 'B1,B2,B3', await titles(A));

  // Another device adds three; a second page on this browser pulls them in.
  remote['data/books.json'] = { sha: 'r2', text: J(all) };
  const B = await ctx.newPage(); await B.goto(BASE + '/index.html'); await B.waitForTimeout(1500);
  check('page B pulled all six', await titles(B) === 'B1,B2,B3,B4,B5,B6', await titles(B));
  await A.waitForTimeout(500);
  check('page A follows storage as it changes', await titles(A) === 'B1,B2,B3,B4,B5,B6', await titles(A));

  // Page A, made stale on purpose (as a suspended page is), then edited.
  await A.evaluate(() => { books = books.slice(0, 3); markSynced('books'); _base.books.raw = localStorage.getItem('myLibrary'); });
  await B.evaluate(() => { books.push(normalizeBook({ id: 1700000000007, title: 'B7', author: 'X' })); save(); });
  await B.waitForTimeout(800);
  puts = [];
  await A.evaluate(() => { books[0].notes = 'edited on A'; save(); });
  await A.waitForTimeout(1500);
  check('a stale page\'s edit does not shrink the repo', remoteTitles() === 'B1,B2,B3,B4,B5,B6,B7', remoteTitles());
  check('the edit still reached the repo', JSON.parse(remote['data/books.json'].text).find(r => r.title === 'B1').notes === 'edited on A');
  check('and the stale page now shows everything', await titles(A) === 'B1,B2,B3,B4,B5,B6,B7', await titles(A));

  // A delete made on a stale page still counts, and so does one made elsewhere.
  await A.evaluate(() => { books = books.filter(b => b.title !== 'B2'); save(); });
  await A.waitForTimeout(1200);
  check('a delete on the page goes through', remoteTitles() === 'B1,B3,B4,B5,B6,B7', remoteTitles());
  await B.waitForTimeout(500);
  check('and the other page drops it too', await titles(B) === 'B1,B3,B4,B5,B6,B7', await titles(B));

  // ── The backstop: whatever state this device is in, a write only adds ──
  // The sha says only what this device believes; the repo's content is what a
  // write is reconciled with. Break every belief at once: the app's list cut
  // to two entries, the sha current, nothing recorded as deleted.
  puts = [];
  await A.evaluate(async () => {
    books = books.slice(0, 2); _base.books.raw = null;   // damaged / stale in every way
    await ghStore.save('books', syncSnapshot('books'));
  });
  await A.waitForTimeout(1500);
  check('a save from a damaged copy cannot remove entries from the repo', remoteTitles() === 'B1,B3,B4,B5,B6,B7', remoteTitles());
  check('and the page gets the entries back', await titles(A) === 'B1,B3,B4,B5,B6,B7', await titles(A));

  // A repo that already has everything is left alone.
  puts = [];
  await A.evaluate(() => ghStore.flushQueue()); await A.evaluate(async () => { ghStore.cache.markDirty(ghStore.files.books); await ghStore.push(ghStore.files.books, 'books'); });
  check('nothing is sent when the repo already has it all', puts.length === 0, String(puts.length));
  check('and the status is clean', (await A.evaluate(() => ghStore.syncStatus())).status === 'ok');

  // Deleting several at once still works: each leaves a tombstone.
  await A.evaluate(() => { books = books.slice(3); save(); });
  await A.waitForTimeout(1200);
  check('a deliberate bulk delete goes through', remoteTitles() === 'B5,B6,B7', remoteTitles());

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
