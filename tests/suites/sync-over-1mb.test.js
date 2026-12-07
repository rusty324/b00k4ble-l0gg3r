// A data file past the Contents API's 1 MB inline limit must still sync.
// Over 1 MB the default response is metadata with content "" and encoding
// "none"; the client must re-read it raw, keep the sha, and — if even that
// fails — report an error rather than treat the empty read as an empty
// library and push over the remote.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const b64 = s => Buffer.from(s).toString('base64');
const unb64 = s => Buffer.from(s, 'base64').toString('utf8');
const pad = 'x'.repeat(700);
const book = i => ({ id: 1700000000000 + i, title: `Remote ${i} Café`, author: 'A', status: 'want', formats: ['ebook'], notes: pad });
const REMOTE = J(Array.from({ length: 1500 }, (_, i) => book(i)), null, 2);
const LOCAL = { id: 1800000000001, title: 'Local only', author: 'B', status: 'read', formats: ['physical'] };

async function scenario(rawBroken) {
  const browser = await launch();
  const ctx = await browser.newContext();
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  const remote = { 'data/books.json': { sha: 'sha-big', text: REMOTE } };
  const log = { raw: 0, puts: 0, putSha: null, noCache: true };
  await ctx.route('https://api.github.com/**', async r => {
    const req = r.request(); const m = new URL(req.url()).pathname.match(/^\/repos\/[^/]+\/[^/]+(?:\/contents\/(.+))?$/);
    if (m && !m[1]) return r.fulfill({ status: 200, contentType: 'application/json', body: '{"private":true}' });
    const path = m ? decodeURIComponent(m[1]) : ''; const f = remote[path];
    if (req.method() === 'GET') {
      if (!f) return r.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"Not Found"}' });
      if ((req.headers().accept || '').includes('raw')) {
        log.raw++;
        return r.fulfill({ status: 200, contentType: 'application/vnd.github.raw+json', body: rawBroken ? '' : f.text });
      }
      const big = Buffer.byteLength(f.text) > 1048576;
      return r.fulfill({ status: 200, contentType: 'application/json',
        body: J({ sha: f.sha, size: Buffer.byteLength(f.text), encoding: big ? 'none' : 'base64', content: big ? '' : b64(f.text) }) });
    }
    const body = JSON.parse(req.postData()); log.puts++; log.putSha = body.sha;
    if (f && body.sha !== f.sha) return r.fulfill({ status: 409, contentType: 'application/json', body: '{"message":"does not match"}' });
    remote[path] = { sha: 'sha-new', text: unb64(body.content) };
    return r.fulfill({ status: 201, contentType: 'application/json', body: J({ content: { sha: 'sha-new' } }) });
  });
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(b => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify([b]));
    for (const k of ['mediaLibrary', 'bookWishlist', 'videoGames']) localStorage.setItem(k, '[]');
    localStorage.setItem('booklogger.datarepo', JSON.stringify({ owner: 'me', repo: 'data', branch: 'main' }));
    localStorage.setItem('booklogger.pat', 'ghp_test');
  }, LOCAL);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(1500);
  await page.evaluate(() => { books[0].notes = 'edited'; save(); });
  await page.waitForTimeout(3500);
  const held = await page.evaluate(() => ghStore.pendingResolutions().map(h => ({ n: h.remote.length })));
  const st0 = await page.evaluate(() => { const x = ghStore.syncStatus(); return { s: x.status, err: x.error && x.error.message }; });
  if (!rawBroken) {
    // The app's decision for a first merge: keep every remote record plus the local one.
    await page.evaluate(async () => {
      const h = ghStore.pendingResolutions()[0];
      await ghStore.resolve(h.path, [...h.remote, ...books.filter(b => !h.remote.some(r => r.id === b.id))]);
    });
    await page.waitForTimeout(1500);
  }
  const st = rawBroken ? st0 : await page.evaluate(() => { const x = ghStore.syncStatus(); return { s: x.status, err: x.error && x.error.message }; });
  const out = remote['data/books.json'];
  await browser.close();
  return { st, held, log, out, errors };
}

(async () => {
  check('fixture is over 1 MB', Buffer.byteLength(REMOTE) > 1048576, `${Math.round(Buffer.byteLength(REMOTE) / 1024)} KB`);

  const ok = await scenario(false);
  check('a >1 MB remote is re-read raw', ok.log.raw >= 1, J(ok.log));
  check('the held first merge sees all 1500 remote records', ok.held.length === 1 && ok.held[0].n === 1500, J(ok.held));
  check('sync ends ok, not a JSON.parse error', ok.st.s === 'ok', J(ok.st));
  const merged = JSON.parse(ok.out.text);
  check('the push merged: all 1500 remote books plus the local one', merged.length === 1501, `${merged.length}`);
  check('the PUT carried the sha from the metadata response', ok.log.putSha === 'sha-big', String(ok.log.putSha));
  check('non-ASCII survived the raw read', merged.some(b => b.title === 'Remote 7 Café'));

  const bad = await scenario(true);
  check('when the raw read comes back empty, sync is not ok and says why', bad.st.s !== 'ok' && /no content/.test(bad.st.err || ''), J(bad.st));
  check('and nothing was pushed over the remote', bad.log.puts === 0 && bad.out.text === REMOTE, `puts=${bad.log.puts}`);

  check('no page errors', ok.errors.length === 0 && bad.errors.length === 0, ok.errors[0] || bad.errors[0] || '');
  process.exit(finish() ? 1 : 0);
})().catch(crash);
