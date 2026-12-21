// Saving several books in quick succession (Save & next / Save & previous in
// the Series view) must keep every edit, however slow GitHub answers. Each
// save starts a push that reads the repo, merges and writes; a save made while
// an earlier push is still on the network used to race it:
//   - the earlier push, on success, forgot every edited id (clearDirty), also
//     the ids of saves it never sent, so a later merge treated those books as
//     "not edited here" and took the repo's old copy — in the repo AND in the
//     app's memory;
//   - pushes ran side by side, each with its own idea of the repo's sha;
//   - a background refresh that was already reading the repo when the user
//     saved wrote the repo's old copy over the edit once its read came back.
// The fake GitHub here answers every request after a delay, as a phone
// network does.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const b64 = s => Buffer.from(s).toString('base64');
const unb64 = s => Buffer.from(s, 'base64').toString('utf8');
const PATH = 'data/books.json';
const BOOKS = Array.from({ length: 8 }, (_, i) => ({ id: 1700000000001 + i, title: `Book ${i + 1}`, author: 'X', status: 'want', formats: ['ebook'], series: `Saga #${i + 1}` }));

const remote = {}; let shaN = 0; let delay = 0; let puts = 0;
const remoteBook = id => JSON.parse(remote[PATH].text).find(r => r.id === id);
async function github(r) {
  const req = r.request();
  const m = new URL(req.url()).pathname.match(/^\/repos\/[^/]+\/[^/]+(?:\/contents\/(.+))?$/);
  if (m && !m[1]) return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  const path = decodeURIComponent(m[1]);
  const wait = delay;
  if (req.method() === 'GET') {
    // What the repo held when the request arrived, answered after the delay.
    const f = remote[path] && { ...remote[path] };
    await new Promise(res => setTimeout(res, wait));
    return f
      ? r.fulfill({ status: 200, contentType: 'application/json', body: J({ sha: f.sha, content: b64(f.text) }) })
      : r.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"Not Found"}' });
  }
  await new Promise(res => setTimeout(res, wait));
  const f = remote[path];
  const body = JSON.parse(req.postData());
  if (f && body.sha !== f.sha) return r.fulfill({ status: 409, contentType: 'application/json', body: '{"message":"does not match"}' });
  const sha = 's' + (++shaN); remote[path] = { sha, text: unb64(body.content) }; puts++;
  return r.fulfill({ status: 201, contentType: 'application/json', body: J({ content: { sha } }) });
}

async function device(browser) {
  const ctx = await browser.newContext();
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('https://api.github.com/**', github);
  const page = await ctx.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(e.message)); page.on('dialog', d => d.accept());
  await page.addInitScript(() => {
    if (localStorage.getItem('myLibrary')) return;
    localStorage.setItem('myLibrary', '[]');
    for (const k of ['mediaLibrary', 'bookWishlist', 'videoGames']) localStorage.setItem(k, '[]');
    localStorage.setItem('activeTab', 'books');
    localStorage.setItem('booklogger.datarepo', JSON.stringify({ owner: 'me', repo: 'data', branch: 'main' }));
    localStorage.setItem('booklogger.pat', 'ghp_test');
  });
  await page.goto(BASE + '/index.html');
  await page.waitForFunction(() => books.length === 8, null, { timeout: 8000 });
  await page.waitForTimeout(500);
  return { ctx, page, errors };
}

// A user's edit, through the same save() every edit form ends in.
const edit = (page, id, fields) => page.evaluate(([id, fields]) => {
  Object.assign(books.find(b => b.id === id), fields); save();
}, [id, fields]);
const settled = page => page.waitForFunction(() => !ghStore.cache.getQueue().length && ghStore.syncStatus().status === 'ok', null, { timeout: 20000 })
  .then(() => true, () => false);
const memTitles = page => page.evaluate(() => books.map(b => b.title));

(async () => {
  const browser = await launch();
  remote[PATH] = { sha: 'r0', text: J(BOOKS, null, 2) };
  const { ctx, page, errors } = await device(browser);

  // ── 1. Eight saves, one every 120 ms, against a 400 ms GitHub ───────
  delay = 400;
  for (const b of BOOKS) { await edit(page, b.id, { title: b.title + ' (edited)' }); await page.waitForTimeout(120); }
  check('sync settles after the burst', await settled(page), J(await page.evaluate(() => ghStore.syncStatus())));
  const lostRepo = BOOKS.filter(b => remoteBook(b.id).title !== b.title + ' (edited)').map(b => b.title);
  check('every edit of the burst reaches the repo', !lostRepo.length, 'lost: ' + J(lostRepo));
  const mem = await memTitles(page);
  const lostMem = BOOKS.filter(b => !mem.includes(b.title + ' (edited)')).map(b => b.title);
  check('and every edit is still in the app', !lostMem.length, 'lost: ' + J(lostMem));
  const storedOk = await page.evaluate(() => JSON.parse(localStorage.getItem('myLibrary')).every(b => b.title.endsWith('(edited)')));
  check('and in the stored library', storedOk);
  check('the burst costs far fewer commits than saves', puts < BOOKS.length, `${puts} commits`);

  // ── 2. The same book edited twice in a row: the last value stays ────
  await edit(page, BOOKS[0].id, { author: 'First' }); await page.waitForTimeout(60);
  await edit(page, BOOKS[0].id, { author: 'Second' });
  check('a double edit settles', await settled(page));
  check('the second edit wins in the repo', remoteBook(BOOKS[0].id).author === 'Second', remoteBook(BOOKS[0].id).author);
  check('and in the app', (await page.evaluate(id => books.find(b => b.id === id).author, BOOKS[0].id)) === 'Second');

  // ── 3. A refresh already reading the repo when the user saves ───────
  // Another device changes a different book meanwhile, so the refresh
  // has something new to bring.
  const other = JSON.parse(remote[PATH].text);
  other.find(b => b.id === BOOKS[7].id).notes = 'from elsewhere';
  remote[PATH] = { sha: 'other1', text: J(other, null, 2) };
  delay = 500;
  await page.evaluate(() => { window._r = ghStore.refresh(); });
  await page.waitForTimeout(700);   // past the folder listing: the file read is on the wire
  await edit(page, BOOKS[3].id, { status: 'read' });
  await page.evaluate(() => window._r);
  check('a refresh settles with a save made during it', await settled(page));
  const s3 = await page.evaluate(id => books.find(b => b.id === id).status, BOOKS[3].id);
  check('the save made during a refresh is kept in the app', s3 === 'read', s3);
  check('and reaches the repo', remoteBook(BOOKS[3].id).status === 'read', remoteBook(BOOKS[3].id).status);
  check('the other device\'s change arrives too',
    remoteBook(BOOKS[7].id).notes === 'from elsewhere' && (await page.evaluate(id => books.find(b => b.id === id).notes, BOOKS[7].id)) === 'from elsewhere');

  // ── 4. Save & next in the Series view, clicked fast ─────────────────
  delay = 400;
  await page.evaluate(() => { localStorage.setItem('viewMode', 'series'); });
  await page.reload(); await page.waitForTimeout(1200);
  await page.evaluate(id => openEditModal(id), BOOKS[0].id);
  // Book 1 … Book 8 are all different series, so give them one to step through.
  for (const b of BOOKS) await page.evaluate(([id]) => { books.find(x => x.id === id).series = 'Run #' + (books.findIndex(x => x.id === id) + 1); }, [b.id]);
  await page.evaluate(() => save()); await settled(page);
  await page.evaluate(id => { closeModal(); render(); openEditModal(id); }, BOOKS[0].id);
  const navShown = await page.evaluate(() => !document.getElementById('f-saveNext').hidden);
  check('Save & next is offered', navShown);
  for (let i = 0; i < BOOKS.length; i++) {
    await page.fill('#f-notes', `note ${i + 1}`);
    if (i < BOOKS.length - 1) await page.click('#f-saveNext'); else await page.click('#modal .modal-footer .btn-primary, #modal button[onclick*="saveBook"]');
    await page.waitForTimeout(80);
  }
  check('Save & next burst settles', await settled(page));
  const notes = BOOKS.map(b => remoteBook(b.id).notes);
  check('every book saved with Save & next has its note in the repo', notes.every((n, i) => n === `note ${i + 1}`), J(notes));
  const memNotes = await page.evaluate(ids => ids.map(id => books.find(b => b.id === id).notes), BOOKS.map(b => b.id));
  check('and in the app', memNotes.every((n, i) => n === `note ${i + 1}`), J(memNotes));

  check('no page errors', !errors.length, errors.join(' | '));
  await ctx.close(); await browser.close();
  process.exit(finish() ? 1 : 0);
})().catch(crash);
