// Setting, changing or removing the sync password, and "Upload all local
// data", re-send whole files. They used to skip the read-before-write merge
// every other push does (ghsync/store.js push(), `rewrite: true`), so a page
// holding an old library in memory — with the shared sha looking current —
// wrote that old library over the repo. They now read the repo first, merge,
// and only ever add to it, like any other write.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const b64 = s => Buffer.from(s).toString('base64');
const unb64 = s => Buffer.from(s, 'base64').toString('utf8');
const bk = (id, t) => ({ id, title: t, author: 'X', status: 'want', formats: ['ebook'] });
const all = [1, 2, 3, 4, 5, 6].map(i => bk(1700000000000 + i, 'B' + i));
const PATH = 'data/books.json';

const remote = {}; let shaN = 0; let puts = [];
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
  if (!f && body.sha) return r.fulfill({ status: 422, contentType: 'application/json', body: '{"message":"sha does not match"}' });
  puts.push(path);
  const sha = 's' + (++shaN); remote[path] = { sha, text: unb64(body.content) };
  return r.fulfill({ status: 201, contentType: 'application/json', body: J({ content: { sha } }) });
}

const titles = page => page.evaluate(() => books.map(b => b.title).sort().join(','));
// The repo's books, decrypted in the page with ghsync's own crypto.js when
// the file is an envelope. -> { enc, titles } or { error }.
const repoBooks = (page, pw = '') => page.evaluate(async ({ text, pw }) => {
  const c = await import('/ghsync/crypto.js');
  let v = JSON.parse(text); const enc = c.isEnvelope(v);
  if (enc) { try { v = await c.decryptJson(v, pw); } catch { return { enc, error: 'cannot decrypt' }; } }
  return { enc, titles: v.filter(r => !r.deleted).map(r => r.title).sort().join(',') };
}, { text: remote[PATH].text, pw });
// Page A's in-memory library cut back to three, as a suspended page holds it,
// while storage and the shared sha say the repo's current version.
const makeStale = page => page.evaluate(() => {
  books = books.slice(0, 3); markSynced('books'); _base.books.raw = localStorage.getItem('myLibrary');
});

(async () => {
  const browser = await launch();
  remote[PATH] = { sha: 'r1', text: J(all.slice(0, 3)) };
  const ctx = await browser.newContext();
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('https://api.github.com/**', github);
  const errors = [];
  const open = async () => {
    const p = await ctx.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept());
    await p.goto(BASE + '/index.html'); await p.waitForTimeout(1500); return p;
  };
  await ctx.addInitScript(() => {
    if (localStorage.getItem('myLibrary')) return;
    localStorage.setItem('myLibrary', '[]');
    for (const k of ['mediaLibrary', 'bookWishlist', 'videoGames']) localStorage.setItem(k, '[]');
    localStorage.setItem('booklogger.datarepo', JSON.stringify({ owner: 'me', repo: 'data', branch: 'main' }));
    localStorage.setItem('booklogger.pat', 'x');
  });
  const A = await open();
  check('page A starts with the three books', await titles(A) === 'B1,B2,B3', await titles(A));

  // Another device adds three; page B on this browser pulls them in, which
  // moves storage and the shared sha on under page A.
  remote[PATH] = { sha: 'r2', text: J(all) };
  const B = await open();
  check('page B pulled all six', await titles(B) === 'B1,B2,B3,B4,B5,B6', await titles(B));
  const SIX = 'B1,B2,B3,B4,B5,B6';

  // ── Enabling a password on a stale page ──
  await makeStale(A);
  puts = [];
  await A.evaluate(async () => { ghStore.setPassword('pw1'); await ghStore.rewriteEncryptedFiles(); });
  let r = await repoBooks(A, 'pw1');
  check('enabling a password on a stale page keeps every book in the repo', r.titles === SIX, J(r));
  check('and the repo file is encrypted with it', r.enc === true, J(r));
  check('and the stale page now shows everything', await titles(A) === SIX, await titles(A));
  check('sync is clean afterwards', (await A.evaluate(() => ghStore.syncStatus())).status === 'ok');

  // ── Changing the password on a stale page ──
  await makeStale(A);
  puts = [];
  await A.evaluate(async () => { ghStore.setPassword('pw2'); await ghStore.rewriteEncryptedFiles(); });
  r = await repoBooks(A, 'pw2');
  check('changing the password on a stale page keeps every book', r.titles === SIX, J(r));
  check('and the repo is re-encrypted with the new password', r.enc === true && !r.error, J(r));
  check('the old password no longer opens it', (await repoBooks(A, 'pw1')).error === 'cannot decrypt');
  check('the books file was written once', puts.filter(p => p === PATH).length === 1, J(puts));

  // ── Removing the password on a stale page ──
  await makeStale(A);
  await A.evaluate(async () => { ghStore.setPassword(''); await ghStore.rewriteEncryptedFiles(); });
  r = await repoBooks(A);
  check('removing the password on a stale page keeps every book', r.titles === SIX, J(r));
  check('and the repo is plaintext again', r.enc === false, J(r));

  // ── A rewrite with nothing to change sends nothing ──
  puts = [];
  await A.evaluate(() => ghStore.rewriteEncryptedFiles());
  check('re-sending files the repo already has writes nothing', puts.length === 0, J(puts));

  // ── "Upload all local data" on a stale page ──
  await makeStale(A);
  puts = [];
  await A.evaluate(() => ghStore.pushAllData());
  await A.waitForTimeout(300);
  r = await repoBooks(A);
  check('"Upload all local data" from a stale page keeps every book', r.titles === SIX, J(r));
  check('and the page shows everything', await titles(A) === SIX, await titles(A));

  // ── An edit queued offline on a stale page, then a password change ──
  // (Through the store, as the backstop suite does: the app's own save()
  // would first reconcile a real stale page with storage.)
  await makeStale(A);
  await ctx.setOffline(true);
  await A.evaluate(async () => { books[0].notes = 'edited on A'; await ghStore.save('books', syncSnapshot('books')); });
  check('the offline edit is queued', await A.evaluate(() => ghStore.cache.isDirty(ghStore.files.books)));
  await ctx.setOffline(false);
  await A.evaluate(async () => { ghStore.setPassword('pw3'); await ghStore.rewriteEncryptedFiles(); });
  r = await repoBooks(A, 'pw3');
  check('an edit on the stale page survives alongside the password change', r.titles === SIX, J(r));
  const b1 = await A.evaluate(async (text) => {
    const c = await import('/ghsync/crypto.js');
    return (await c.decryptJson(JSON.parse(text), 'pw3')).find(x => x.title === 'B1');
  }, remote[PATH].text);
  check('and the edit itself reached the repo', b1 && b1.notes === 'edited on A', J(b1));

  // ── A repo encrypted with a password this page never had is left alone ──
  const foreign = await A.evaluate(async (list) => {
    const c = await import('/ghsync/crypto.js'); return JSON.stringify(await c.encryptJson(list, 'someone-else'));
  }, all);
  remote[PATH] = { sha: 'r9', text: foreign };
  await A.evaluate(() => ghStore.cache.setSha(ghStore.files.books, 'r9'));
  await makeStale(A);
  puts = [];
  await A.evaluate(async () => { ghStore.setPassword('mine'); await ghStore.rewriteEncryptedFiles(); });
  check('a file this page cannot decrypt is never overwritten', remote[PATH].text === foreign && !puts.includes(PATH), J(puts));
  check('and the write stays queued', await A.evaluate(() => ghStore.cache.isDirty(ghStore.files.books)));

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
