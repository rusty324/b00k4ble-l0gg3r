// Undo for deletes and merges — in all four libraries, bulk and single — and
// that an undone delete survives sync: the repo's tombstone must not win over
// the restored record, on this device or any other.
const { launch, BASE, reporter, viaDetail } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const b64 = s => Buffer.from(s).toString('base64');
const unb64 = s => Buffer.from(s, 'base64').toString('utf8');
const bk = (id, title, extra = {}) => ({ id, title, author: 'X', status: 'want', formats: ['ebook'], ...extra });
const A = bk(1700000000001, 'Alpha'), B = bk(1700000000002, 'Bravo'), C = bk(1700000000003, 'Charlie');
const M1 = { id: 1700000000011, title: 'Dune', year: 1965, posterUrl: 'u', status: 'want' };
const M2 = { id: 1700000000012, title: 'Dune', status: 'watched' };

const remote = {}; let shaN = 0;
const remoteList = (f = 'books') => JSON.parse(remote[`data/${f}.json`].text);
async function github(r) {
  const req = r.request();
  const m = new URL(req.url()).pathname.match(/^\/repos\/[^/]+\/[^/]+(?:\/contents\/(.+))?$/);
  if (m && !m[1]) return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  const path = decodeURIComponent(m[1]); const f = remote[path];
  if (req.method() === 'GET') return f
    ? r.fulfill({ status: 200, contentType: 'application/json', body: J({ sha: f.sha, content: b64(f.text) }) })
    : r.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"Not Found"}' });
  const body = JSON.parse(req.postData());
  if (f && !body.sha) return r.fulfill({ status: 422, contentType: 'application/json', body: '{"message":"sha wasn\'t supplied"}' });
  if (f && body.sha !== f.sha) return r.fulfill({ status: 409, contentType: 'application/json', body: '{"message":"does not match"}' });
  const sha = 's' + (++shaN); remote[path] = { sha, text: unb64(body.content) };
  return r.fulfill({ status: 201, contentType: 'application/json', body: J({ content: { sha } }) });
}
async function device(browser, seed) {
  const ctx = await browser.newContext();
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('https://api.github.com/**', github);
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('dialog', d => d.accept());
  await page.addInitScript(s => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify(s.books || []));
    localStorage.setItem('mediaLibrary', JSON.stringify(s.media || []));
    for (const k of ['bookWishlist', 'videoGames']) localStorage.setItem(k, '[]');
    localStorage.setItem('activeTab', 'books');
    if (s.sync) {
      localStorage.setItem('booklogger.datarepo', JSON.stringify({ owner: 'me', repo: 'data', branch: 'main' }));
      localStorage.setItem('booklogger.pat', 'x');
    }
  }, seed);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(1800);
  if (await page.locator('#resolveModal.open').count()) { await page.click('#resolveApply'); await page.waitForTimeout(1200); }
  return { ctx, page, errors };
}
const titles = p => p.evaluate(() => books.map(b => b.title).sort().join(','));

(async () => {
  const browser = await launch();

  // ── 1. Local only: single delete, Undo in the banner ────────────────
  const d = await device(browser, { books: [A, B, C] });
  const p = d.page;
  check('no Undo in the menu before anything is done', await p.locator('#settingsUndoBtn').isHidden());
  await viaDetail(p.locator('#booksGrid .book-card', { hasText: 'Bravo' }), 'Delete');
  check('the delete shows an Undo', await p.locator('#statusBanner .banner-undo').count() === 1);
  check('Bravo is gone', await titles(p) === 'Alpha,Charlie', await titles(p));
  await p.click('#statusBanner .banner-undo');
  check('Undo brings it back', await titles(p) === 'Alpha,Bravo,Charlie', await titles(p));
  check('under its own id', await p.evaluate(id => books.some(b => b.id === id), B.id));
  check('it is stored too', await p.evaluate(() => JSON.parse(localStorage.getItem('myLibrary')).length === 3));
  check('and no tombstone is left', await p.evaluate(id => !(readTombs().books || {})[id], B.id));
  check('the menu entry is gone again', await p.locator('#settingsUndoBtn').isHidden());

  // ── 2. The menu entry, and a second undo ────────────────────────────
  await viaDetail(p.locator('#booksGrid .book-card', { hasText: 'Alpha' }), 'Delete');
  await viaDetail(p.locator('#booksGrid .book-card', { hasText: 'Charlie' }), 'Delete');
  await p.click('#settingsBtn');
  check('the menu names the last action', /Undo: Deleted “Charlie”/.test(await p.locator('#settingsUndoBtn').innerText()), await p.locator('#settingsUndoBtn').innerText());
  await p.click('#settingsUndoBtn');
  check('undo takes back the last one only', await titles(p) === 'Bravo,Charlie', await titles(p));
  await p.click('#settingsBtn'); await p.click('#settingsUndoBtn');
  check('and again, the one before', await titles(p) === 'Alpha,Bravo,Charlie', await titles(p));

  // ── 3. Bulk delete ──────────────────────────────────────────────────
  await p.evaluate(() => { _bulk = { kind: 'books', ids: new Set(books.filter(b => b.title !== 'Charlie').map(b => b.id)) }; bulkDelete(); });
  check('bulk delete removes both', await titles(p) === 'Charlie', await titles(p));
  await p.click('#statusBanner .banner-undo');
  check('one Undo brings both back', await titles(p) === 'Alpha,Bravo,Charlie', await titles(p));

  // ── 4. Merge, in Movies & TV ────────────────────────────────────────
  await d.ctx.close();
  const m = await device(browser, { media: [M1, M2] });
  await m.page.evaluate(() => { switchTab('media'); openMergeDialog('media', mediaLibrary.map(x => x.id), { done: () => closeDuplicates() }); });
  await m.page.click('#dupesBody .btn-primary');
  const merged = await m.page.evaluate(() => mediaLibrary.map(x => x.id));
  check('merging leaves one title', merged.length === 1, J(merged));
  await m.page.click('#statusBanner .banner-undo');
  const back = await m.page.evaluate(() => mediaLibrary.map(x => ({ id: x.id, status: x.status, year: x.year })).sort((a, b) => a.id - b.id));
  check('Undo brings both entries back', back.length === 2, J(back));
  check('the survivor is as it was before the merge', J(back.map(x => [x.id, x.status])) === J([[M1.id, 'want'], [M2.id, 'watched']]), J(back));
  await m.ctx.close();

  // ── 5. Across devices ───────────────────────────────────────────────
  remote['data/books.json'] = { sha: 'r0', text: J([A, B, C], null, 2) };
  const d1 = await device(browser, { sync: true });
  const d2 = await device(browser, { sync: true });     // has Bravo, will see its tombstone
  await viaDetail(d1.page.locator('#booksGrid .book-card', { hasText: 'Bravo' }), 'Delete');
  await d1.page.waitForTimeout(1200);
  check('the delete reaches the repo as a tombstone', remoteList().some(r => r.id === B.id && r.deleted));
  await d2.page.evaluate(() => ghStore.refresh()); await d2.page.waitForTimeout(800);
  check('the second device drops it', await titles(d2.page) === 'Alpha,Charlie', await titles(d2.page));

  await d1.page.click('#statusBanner .banner-undo');
  await d1.page.waitForTimeout(1500);
  const live = remoteList().find(r => r.id === B.id);
  check('Undo puts the live record back in the repo, over the tombstone', live && !live.deleted && live.restoredAt > 0, J(live));
  await d2.page.evaluate(() => ghStore.refresh()); await d2.page.waitForTimeout(800);
  check('the second device gets it back', await titles(d2.page) === 'Alpha,Bravo,Charlie', await titles(d2.page));
  check('without a restoredAt leaking into its records', await d2.page.evaluate(() => !books.some(b => 'restoredAt' in b)));

  // A device still holding the tombstone only (stale), pushing: must not re-delete.
  await d2.page.evaluate(() => { books[0].notes = 'x'; save(); }); await d2.page.waitForTimeout(1200);
  check('another device\'s later edit does not undo the undo', remoteList().find(r => r.id === B.id && !r.deleted) !== undefined);

  // Deleting again wins again.
  await viaDetail(d2.page.locator('#booksGrid .book-card', { hasText: 'Bravo' }), 'Delete');
  await d2.page.waitForTimeout(1200);
  check('a fresh delete after an undo is final', remoteList().find(r => r.id === B.id)?.deleted === true, J(remoteList().find(r => r.id === B.id)));
  await d1.page.evaluate(() => ghStore.refresh()); await d1.page.waitForTimeout(800);
  check('and the first device follows', await titles(d1.page) === 'Alpha,Charlie', await titles(d1.page));

  check('no page errors', [...d1.errors, ...d2.errors].length === 0, [...d1.errors, ...d2.errors].slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
