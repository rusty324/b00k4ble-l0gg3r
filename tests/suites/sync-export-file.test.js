// A data repo whose books.json is not a bare list. The reported case: a new
// computer connected to a library of 1000+ books read nothing, and History's
// Preview said "books.json at that version isn't a list of records". The file
// the app's own Export writes is { lastUpdatedOn, items }; one put in the repo
// by hand used to stop every device. It is now read as the list it holds, and
// any other non-list is reported with what it holds instead of a silent,
// empty library.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const b64 = s => Buffer.from(s).toString('base64');
const unb64 = s => Buffer.from(s, 'base64').toString('utf8');
const FOLDER = 'mediaLibrarySaveData';
const BOOKS = `${FOLDER}/books.json`;

// Big enough to be over the Contents API's 1 MB inline limit, as a real
// 1000-book library is, so the raw-read path is exercised too.
const many = Array.from({ length: 1100 }, (_, i) => ({
  id: 1700000000000 + i, title: `Book ${i}`, author: 'Author', status: 'read', formats: ['ebook'],
  notes: 'x'.repeat(900),
}));

function fakeGithub(repo) {
  let n = 0;
  const latest = path => (repo[path] || []).at(-1);
  const commit = (path, text) => {
    n++;
    const v = { commit: `c${n}`, sha: `b${n}`, text, date: new Date(Date.UTC(2026, 11, 1, 10, n)).toISOString() };
    (repo[path] = repo[path] || []).push(v);
    return v;
  };
  const handler = async r => {
    const req = r.request();
    const url = new URL(req.url());
    if (/^\/repos\/[^/]+\/[^/]+\/commits$/.test(url.pathname)) {
      const list = [...(repo[url.searchParams.get('path')] || [])].reverse()
        .map(v => ({ sha: v.commit, commit: { message: 'Update', committer: { date: v.date } } }));
      return r.fulfill({ status: 200, contentType: 'application/json', body: J(list) });
    }
    const m = url.pathname.match(/^\/repos\/[^/]+\/[^/]+(?:\/contents\/(.+))?$/);
    if (m && !m[1]) return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    const path = decodeURIComponent(m[1]);
    if (req.method() === 'GET') {
      const ref = url.searchParams.get('ref');
      const f = !ref || ref === 'main' ? latest(path) : (repo[path] || []).find(v => v.commit === ref);
      if (!f) return r.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"Not Found"}' });
      const raw = /raw/.test(req.headers().accept || '');
      if (raw) return r.fulfill({ status: 200, contentType: 'application/octet-stream', body: f.text });
      const big = Buffer.byteLength(f.text) > 1024 * 1024;
      return r.fulfill({ status: 200, contentType: 'application/json',
        body: J(big ? { sha: f.sha, size: Buffer.byteLength(f.text), content: '', encoding: 'none' }
                    : { sha: f.sha, size: Buffer.byteLength(f.text), content: b64(f.text), encoding: 'base64' }) });
    }
    const body = JSON.parse(req.postData()); const f = latest(path);
    if (f && body.sha !== f.sha) return r.fulfill({ status: 409, contentType: 'application/json', body: '{"message":"does not match"}' });
    const v = commit(path, unb64(body.content));
    return r.fulfill({ status: 201, contentType: 'application/json', body: J({ content: { sha: v.sha } }) });
  };
  return { handler, commit, latest };
}

async function newDevice(browser, gh) {
  const ctx = await browser.newContext();
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('https://api.github.com/**', gh.handler);
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => d.accept());
  await page.addInitScript(folder => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    for (const k of ['myLibrary', 'mediaLibrary', 'bookWishlist', 'videoGames']) localStorage.setItem(k, '[]');
    localStorage.setItem('activeTab', 'books');
    localStorage.setItem('booklogger.datarepo', JSON.stringify({ owner: 'me', repo: 'data', branch: 'main' }));
    localStorage.setItem('booklogger.datafolder', folder);
    localStorage.setItem('booklogger.pat', 'ghp_test');
  }, FOLDER);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(2500);
  return { ctx, page, errors };
}

(async () => {
  const browser = await launch();

  // ── 1. An export file in the repo ───────────────────────────────────
  const repo1 = {};
  const gh1 = fakeGithub(repo1);
  gh1.commit(BOOKS, J({ lastUpdatedOn: '2026-12-01T10:00:00.000Z', items: many }, null, 2));
  const d1 = await newDevice(browser, gh1);
  const count = () => d1.page.evaluate(() => books.length);
  check('a new device reads every book from an exported file in the repo', await count() === 1100, String(await count()));
  const st1 = await d1.page.evaluate(() => ghStore.syncStatus());
  check('and sync is not in error', st1.status !== 'error', J(st1));

  const read = await d1.page.evaluate(async () => {
    const v = await ghStore.history('books');
    try { return (await ghStore.readVersion('books', v[0].sha)).length; } catch (e) { return e.message; }
  });
  check('History reads that version as its 1100 records', read === 1100, String(read));

  await d1.page.evaluate(() => { books[0].title = 'Edited here'; save(); });
  await d1.page.waitForTimeout(2500);
  const after = JSON.parse(gh1.latest(BOOKS).text);
  check('the next upload writes the file back as a plain list, every record kept',
    Array.isArray(after) && after.length === 1100 && after.some(r => r.title === 'Edited here'),
    Array.isArray(after) ? String(after.length) : Object.keys(after).join(','));
  check('no page errors (export file)', d1.errors.length === 0, d1.errors.join(' | '));
  await d1.ctx.close();

  // ── 2. Some other object: reported, never overwritten ───────────────
  const repo2 = {};
  const gh2 = fakeGithub(repo2);
  const foreign = J({ owner: 'another tool', entries: [{ id: 1 }] });
  gh2.commit(BOOKS, foreign);
  const d2 = await newDevice(browser, gh2);
  const st2 = await d2.page.evaluate(() => { const s = ghStore.syncStatus(); return { status: s.status, msg: s.error?.message }; });
  check('a new device facing a file that is not a list says so, instead of a quietly empty library',
    st2.status === 'error' && /isn't a list of records/.test(st2.msg) && /"owner", "entries"/.test(st2.msg), J(st2));
  await d2.page.evaluate(() => ghStore.refresh()); await d2.page.waitForTimeout(500);
  const st2b = await d2.page.evaluate(() => ghStore.syncStatus().status);
  check('the error stays after a refresh that finds the same file', st2b === 'error', st2b);
  const msg = await d2.page.evaluate(async () => {
    const v = await ghStore.history('books');
    try { await ghStore.readVersion('books', v[0].sha); return 'read'; } catch (e) { return e.message; }
  });
  check('History names what the version holds', /it holds a JSON object with the keys "owner", "entries"/.test(msg), msg);
  await d2.page.evaluate(d => { books.push(normalizeBook(d)); save(); }, { id: 42, title: 'Mine', author: 'Me', status: 'want', formats: ['ebook'] });
  await d2.page.waitForTimeout(2000);
  check('a write never replaces that file', gh2.latest(BOOKS).text === foreign && repo2[BOOKS].length === 1);
  check('no page errors (foreign file)', d2.errors.length === 0, d2.errors.join(' | '));

  await d2.ctx.close();

  // ── 3. A file cut off mid-record: reported, never written over ──────
  const repo3 = {};
  const gh3 = fakeGithub(repo3);
  const cut = J(many.slice(0, 5), null, 2).slice(0, 2000);
  gh3.commit(BOOKS, cut);
  const d3 = await newDevice(browser, gh3);
  const st3 = await d3.page.evaluate(() => { const s = ghStore.syncStatus(); return { status: s.status, msg: s.error?.message }; });
  check('a cut-off file is reported as cut off, with where it ends',
    st3.status === 'error' && /looks cut off: it ends mid-record after 2000 bytes/.test(st3.msg) && /Restore an earlier version/.test(st3.msg), J(st3));
  await d3.page.evaluate(d => { books.push(normalizeBook(d)); save(); }, { id: 43, title: 'Mine', author: 'Me', status: 'want', formats: ['ebook'] });
  await d3.page.waitForTimeout(2000);
  check('a device with its own books never writes over a file it could not parse',
    gh3.latest(BOOKS).text === cut && repo3[BOOKS].length === 1);
  check('no page errors (cut-off file)', d3.errors.length === 0, d3.errors.join(' | '));

  await browser.close();
  process.exit(finish() ? 1 : 0);
})().catch(crash);
