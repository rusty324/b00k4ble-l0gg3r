// Edits must not silently revert in a sync merge. Records carry per-field edit
// stamps (`_ts`, js/app/state.js stampChanges), and two copies of one record
// combine field by field (ghsync/store.js mergeFields): two devices editing
// different fields of one book both keep their edit, and a device that merges
// without knowing what it edited (seeded, moved folder, resolved, an older
// version's queue) no longer has its stale copy win every field.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const b64 = s => Buffer.from(s).toString('base64');
const unb64 = s => Buffer.from(s, 'base64').toString('utf8');
const bk = (id, title) => ({ id, title, author: 'X', status: 'want', formats: ['ebook'] });
const A = bk(1700000000001, 'Alpha'), B = bk(1700000000002, 'Bravo'), C = bk(1700000000003, 'Charlie'), D = bk(1700000000004, 'Delta');
const PATH = 'data/books.json';

const remote = {}; let shaN = 0;
const remoteBook = id => JSON.parse(remote[PATH].text).find(r => r.id === id);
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
  const sha = 's' + (++shaN); remote[path] = { sha, text: unb64(body.content) };
  return r.fulfill({ status: 201, contentType: 'application/json', body: J({ content: { sha } }) });
}

async function device(browser, { repo = true } = {}) {
  const ctx = await browser.newContext();
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('https://api.github.com/**', github);
  const errors = [];
  const open = async () => {
    const page = await ctx.newPage(); page.on('pageerror', e => errors.push(e.message)); page.on('dialog', d => d.accept());
    await page.addInitScript(s => {
      if (localStorage.getItem('myLibrary')) return;
      localStorage.setItem('myLibrary', JSON.stringify(s.books));
      for (const k of ['mediaLibrary', 'bookWishlist', 'videoGames']) localStorage.setItem(k, '[]');
      localStorage.setItem('activeTab', 'books');
      if (s.repo) {
        localStorage.setItem('booklogger.datarepo', JSON.stringify({ owner: 'me', repo: 'data', branch: 'main' }));
        localStorage.setItem('booklogger.pat', 'ghp_test');
      }
    }, { repo, books: repo ? [] : [A, B, C, D] });
    await page.goto(BASE + '/index.html'); await page.waitForTimeout(1800);
    return page;
  };
  return { ctx, errors, open };
}

// A user's edit, through the same save() every edit form ends in.
const edit = (page, id, fields) => page.evaluate(([id, fields]) => {
  Object.assign(books.find(b => b.id === id), fields); save();
}, [id, fields]);
const book = (page, id) => page.evaluate(id => { const b = books.find(b => b.id === id); return { title: b.title, author: b.author, status: b.status, rating: b.rating }; }, id);

(async () => {
  const browser = await launch();
  remote[PATH] = { sha: 'r1', text: J([A, B, C, D], null, 2) };
  const dev1 = await device(browser), dev2 = await device(browser);
  const p1 = await dev1.open(), p2 = await dev2.open();
  check('both devices start with the repo\'s four books',
    (await p1.evaluate(() => books.length)) === 4 && (await p2.evaluate(() => books.length)) === 4);

  // ── 1. Two devices edit different fields of one book ────────────────
  await edit(p1, A.id, { author: 'Ann Writer' }); await p1.waitForTimeout(1200);
  check('device 1\'s edit reaches the repo, stamped', remoteBook(A.id).author === 'Ann Writer' && remoteBook(A.id)._ts?.author > 0, J(remoteBook(A.id)));
  // Device 2 has not refreshed: it still holds the old author.
  await edit(p2, A.id, { status: 'read' }); await p2.waitForTimeout(1500);
  const a = remoteBook(A.id);
  check('device 2\'s edit to another field keeps device 1\'s', a.author === 'Ann Writer' && a.status === 'read', J(a));
  check('the repo record stamps exactly the two edited fields', J(Object.keys(a._ts || {}).sort()) === J(['author', 'status']), J(a._ts));
  const s2 = await book(p2, A.id);
  check('device 2 now shows both edits', s2.author === 'Ann Writer' && s2.status === 'read', J(s2));
  await p1.evaluate(() => ghStore.refresh()); await p1.waitForTimeout(600);
  const s1 = await book(p1, A.id);
  check('and device 1 gains device 2\'s after a refresh', s1.author === 'Ann Writer' && s1.status === 'read', J(s1));

  // ── 2. The same field on both: the later edit wins, wherever it was ─
  await edit(p1, A.id, { status: 'reading' }); await p1.waitForTimeout(1200);
  await p2.evaluate(() => { const s = readStamps(); s.books[1700000000001].status = Date.now() - 864e5; writeStamps(s); });
  await p2.evaluate(() => { ghStore.cache.markDirty(ghStore.files.books); ghStore.cache.setDirtyIds(ghStore.files.books, [1700000000001]); return ghStore.flushQueue(); });
  await p2.waitForTimeout(800);
  check('a copy with an older stamp on a field does not take it back', remoteBook(A.id).status === 'reading', J(remoteBook(A.id)));

  // ── 3. A merge that does not know what it edited (folder move, seed,
  //       resolver, an older version's queue) no longer reverts ────────
  await edit(p1, B.id, { title: 'Bravo, Revised' }); await p1.waitForTimeout(1200);
  check('device 1 retitles Bravo', remoteBook(B.id).title === 'Bravo, Revised');
  await p2.evaluate(path => { ghStore.cache.markDirty(path); ghStore.cache.setDirtyIds(path, null); }, PATH);
  check('device 2 is queued with no record of what it edited',
    await p2.evaluate(path => ghStore.cache.isDirty(path) && ghStore.cache.getDirtyIds(path) == null, PATH));
  await p2.evaluate(() => ghStore.flushQueue()); await p2.waitForTimeout(1000);
  check('its stale Bravo does not revert device 1\'s title in the repo', remoteBook(B.id).title === 'Bravo, Revised', J(remoteBook(B.id)));
  check('and device 2 takes the new title', (await book(p2, B.id)).title === 'Bravo, Revised', J(await book(p2, B.id)));

  // ── 4. Stamps stay out of the app's own data ────────────────────────
  check('no record in memory or in the stored library carries stamps', await p1.evaluate(() =>
    !books.some(b => '_ts' in b) && !JSON.parse(localStorage.getItem('myLibrary')).some(b => '_ts' in b)));
  check('a book nobody edited carries none in the repo either', !('_ts' in remoteBook(D.id)), J(remoteBook(D.id)));

  // ── 5. Background discovery is not an edit ──────────────────────────
  const coverStamp = await p1.evaluate(id => {
    books.find(b => b.id === id).coverUrl = 'https://example.com/c.jpg'; saveLocal();
    return stampsFor('books')[id] || null;
  }, C.id);
  check('a found cover (saveLocal) is not stamped', coverStamp === null, J(coverStamp));

  // ── 6. A clock that runs behind still moves a stamp forward ─────────
  const ahead = Date.now() + 36e5;
  const after = await p1.evaluate(([id, ahead]) => {
    const s = readStamps(); (s.books[id] ||= {}).rating = ahead; writeStamps(s);
    books.find(b => b.id === id).rating = 4; save();
    return stampsFor('books')[id].rating;
  }, [D.id, ahead]);
  check('a new edit is stamped after the stamp it replaces', after > ahead, `${after} vs ${ahead}`);

  // ── 7. The first-sync resolver: "this device's" copy stays chosen ───
  const picked = await p1.evaluate(() => {
    const l = { id: 9, title: 'Mine', author: 'X', status: 'want' };
    const r = { id: 9, title: 'Theirs', author: 'X', status: 'want', _ts: { title: Date.now() + 864e5 } };
    const out = resolvedRecords('books', [l], [r], { mode: 'merge', pick: { 9: 'device' } })[0];
    return { title: out.title, beats: out._ts.title > r._ts.title };
  });
  check('choosing this device\'s copy stamps it past the repo\'s', picked.title === 'Mine' && picked.beats, J(picked));

  await dev1.ctx.close(); await dev2.ctx.close();

  // ── 8. Two pages of one browser editing different fields ────────────
  const local = await device(browser, { repo: false });
  const t1 = await local.open(), t2 = await local.open();
  // Page 1 has an unsaved change in memory when page 2 saves another field.
  await t1.evaluate(id => { books.find(b => b.id === id).status = 'read'; }, C.id);
  await edit(t2, C.id, { author: 'Cee Author' }); await t1.waitForTimeout(500);
  await t1.evaluate(() => save());
  const stored = await t1.evaluate(id => JSON.parse(localStorage.getItem('myLibrary')).find(b => b.id === id), C.id);
  check('both pages\' edits to one book are kept', stored.author === 'Cee Author' && stored.status === 'read', J(stored));
  const st = await t1.evaluate(id => stampsFor('books')[id], C.id);
  check('and each field is stamped by the page that edited it', st && st.author > 0 && st.status > 0, J(st));
  await local.ctx.close();

  const errors = [...dev1.errors, ...dev2.errors, ...local.errors];
  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
