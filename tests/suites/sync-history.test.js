// Sync history: every upload from this device is logged with what it did to
// the repo's copy (added / changed / removed), and an earlier version of a
// collection can be restored from the data repo's commits — bringing back
// what was lost or reverted, keeping what was added since.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const b64 = s => Buffer.from(s).toString('base64');
const unb64 = s => Buffer.from(s, 'base64').toString('utf8');
const bk = (id, title) => ({ id, title, author: 'X', status: 'want', formats: ['ebook'] });
const A = bk(1700000000001, 'Alpha'), B = bk(1700000000002, 'Bravo'), C = bk(1700000000003, 'Charlie'), D = bk(1700000000004, 'Delta');

// A fake GitHub that keeps every version of every file as a commit, with the
// commits API and ?ref= reads that history needs.
const repo = {};          // path -> [{ commit, sha, text, date, message }], oldest first
let n = 0;
const latest = path => (repo[path] || []).at(-1);
function commit(path, text, message = `Update ${path}`) {
  n++;
  const v = { commit: `c${String(n).padStart(3, '0')}`, sha: `b${n}`, text, message,
              date: new Date(Date.UTC(2026, 11, 1, 10, n)).toISOString() };
  (repo[path] = repo[path] || []).push(v);
  return v;
}
const remoteBooks = () => JSON.parse(latest('data/books.json').text);
const liveTitles = recs => recs.filter(r => !r.deleted).map(r => r.title).sort().join(',');

async function github(r) {
  const req = r.request();
  const url = new URL(req.url());
  if (/^\/repos\/[^/]+\/[^/]+\/commits$/.test(url.pathname)) {
    const list = [...(repo[url.searchParams.get('path')] || [])].reverse()
      .map(v => ({ sha: v.commit, commit: { message: v.message, committer: { date: v.date } } }));
    return r.fulfill({ status: 200, contentType: 'application/json', body: J(list) });
  }
  const m = url.pathname.match(/^\/repos\/[^/]+\/[^/]+(?:\/contents\/(.+))?$/);
  if (m && !m[1]) return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  const path = decodeURIComponent(m[1]);
  if (req.method() === 'GET') {
    const ref = url.searchParams.get('ref');
    const f = !ref || ref === 'main' ? latest(path) : (repo[path] || []).find(v => v.commit === ref);
    return f ? r.fulfill({ status: 200, contentType: 'application/json', body: J({ sha: f.sha, content: b64(f.text) }) })
             : r.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"Not Found"}' });
  }
  const body = JSON.parse(req.postData()); const f = latest(path);
  if (f && body.sha !== f.sha) return r.fulfill({ status: 409, contentType: 'application/json', body: '{"message":"does not match"}' });
  const v = commit(path, unb64(body.content), body.message);
  return r.fulfill({ status: 201, contentType: 'application/json', body: J({ content: { sha: v.sha } }) });
}

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext();
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('https://api.github.com/**', github);
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => d.accept());
  await page.addInitScript(s => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify(s));
    for (const k of ['mediaLibrary', 'bookWishlist', 'videoGames']) localStorage.setItem(k, '[]');
    localStorage.setItem('activeTab', 'books');
    localStorage.setItem('booklogger.datarepo', JSON.stringify({ owner: 'me', repo: 'data', branch: 'main' }));
    localStorage.setItem('booklogger.pat', 'ghp_test');
  }, [A, B, C]);
  const titles = () => page.evaluate(() => books.map(b => b.title).sort().join(','));
  const log = () => page.evaluate(() => ghStore.pushLog());
  const pick = (e, ...k) => J(Object.fromEntries(k.map(x => [x, e[x]])));

  // ── 1. The first upload is logged ───────────────────────────────────
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(2000);
  let l = await log();
  check('the first upload creates the file and is logged as 3 added',
    l.length === 1 && pick(l[0], 'collection', 'added', 'changed', 'removed', 'before', 'after') === J({ collection: 'books', added: 3, changed: 0, removed: 0, before: 0, after: 3 }), J(l));

  // ── 2. An edit and an addition ──────────────────────────────────────
  await page.evaluate(d => { books.find(b => b.title === 'Bravo').title = 'Bravo2'; books.push(normalizeBook(d)); save(); }, D);
  await page.waitForTimeout(1500);
  l = await log();
  check('an edit plus an addition logs +1 added, ~1 changed, 3 → 4 records',
    l.length === 2 && pick(l[0], 'added', 'changed', 'removed', 'before', 'after') === J({ added: 1, changed: 1, removed: 0, before: 3, after: 4 }), J(l[0]));

  // ── 3. A deletion ───────────────────────────────────────────────────
  await page.evaluate(id => { books = books.filter(b => b.id !== id); save(); }, C.id);
  await page.waitForTimeout(1500);
  l = await log();
  check('a deletion (a tombstone) logs −1 removed, 4 → 3 records',
    l.length === 3 && pick(l[0], 'added', 'changed', 'removed', 'before', 'after') === J({ added: 0, changed: 0, removed: 1, before: 4, after: 3 }), J(l[0]));

  // A save that changes nothing sends nothing, and logs nothing.
  await page.evaluate(() => save()); await page.waitForTimeout(1200);
  check('a save the repo already has is not logged', (await log()).length === 3);

  // ── 4. The log in the sync panel ────────────────────────────────────
  await page.evaluate(() => openSyncModal());
  await page.click('.settings-section[data-section="history"] summary');
  const rows = page.locator('#ghPushLog li');
  check('the History section lists the three uploads', await rows.count() === 3, String(await rows.count()));
  check('newest first, and the one that removed a record is highlighted',
    /−1 removed/.test(await rows.nth(0).textContent()) && await rows.nth(0).evaluate(e => e.classList.contains('gh-log-shrank'))
    && !(await rows.nth(1).evaluate(e => e.classList.contains('gh-log-shrank'))), await rows.nth(0).textContent());

  // ── 5. Another device wrecks the library ────────────────────────────
  // A stale device deletes Alpha and reverts Bravo2's title; this one pulls it.
  const wreck = remoteBooks().map(r => r.id === A.id ? { id: A.id, deleted: true, deletedAt: Date.now() }
                                    : r.id === B.id ? { ...r, title: 'Wrecked' } : r);
  commit('data/books.json', J(wreck, null, 2));
  await page.evaluate(() => ghStore.refresh()); await page.waitForTimeout(800);
  check('the other device\'s damage arrives here', await titles() === 'Delta,Wrecked', await titles());

  // ── 6. Versions, and what restoring each would do ───────────────────
  const versions = await page.evaluate(() => ghStore.history('books'));
  check('the repo lists four versions of books.json, newest first',
    versions.length === 4 && versions[0].sha === latest('data/books.json').commit && versions[3].sha === repo['data/books.json'][0].commit, J(versions.map(v => v.sha)));
  const plan = await page.evaluate(async v => previewRestore('books', await ghStore.readVersion('books', v)), versions[1].sha);
  check('previewing the version before the damage: 1 back, 1 reverted, 1 unchanged, nothing new',
    J(plan) === J({ total: 3, back: [A.id], revert: [B.id], same: 1, keptNew: 0 }), J(plan));
  const first = await page.evaluate(async v => previewRestore('books', await ghStore.readVersion('books', v)), versions[3].sha);
  check('previewing the very first version: records added since are kept, a deleted one would come back',
    first.keptNew === 1 && J(first.back.sort()) === J([A.id, C.id].sort()) && J(first.revert) === J([B.id]), J(first));
  const missing = await page.evaluate(() => ghStore.readVersion('books', 'nope').then(() => 'read', e => e.name));
  check('a version that does not exist is an error, not an empty library', missing === 'NotFoundError', missing);

  // ── 7. Restoring through the panel ──────────────────────────────────
  await page.click('#ghShowVersions'); await page.waitForTimeout(600);
  const listed = page.locator('#ghHistory .gh-version');
  check('Show versions lists them', await listed.count() === 4, String(await listed.count()));
  await listed.nth(1).locator('button', { hasText: 'Preview' }).click(); await page.waitForTimeout(600);
  const said = await page.locator('#ghRestorePreview').textContent();
  check('the preview says what will happen', /has 3 records/.test(said) && /brings back 1 record/.test(said) && /puts 1 record back/.test(said), said);
  await page.click('#ghRestore'); await page.waitForTimeout(2000);
  check('after restoring, the library is as it was before the damage', await titles() === 'Alpha,Bravo2,Delta', await titles());
  check('and so is the repo', liveTitles(remoteBooks()) === 'Alpha,Bravo2,Delta', liveTitles(remoteBooks()));
  const alpha = remoteBooks().find(r => r.id === A.id);
  check('Alpha travels marked restored, so it beats the other device\'s tombstone', !alpha.deleted && alpha.restoredAt > 0, J(alpha));
  check('the deletion this device made before that version stays deleted', !!remoteBooks().find(r => r.id === C.id)?.deleted);
  l = await log();
  check('the restore is logged as an upload: +1 added, ~1 changed', pick(l[0], 'added', 'changed', 'removed') === J({ added: 1, changed: 1, removed: 0 }), J(l[0]));
  check('the damaged version is still in the history, so a restore can itself be undone',
    (await page.evaluate(() => ghStore.history('books'))).length === 5);

  await page.reload(); await page.waitForTimeout(2000);
  check('after a reload the restore holds', await titles() === 'Alpha,Bravo2,Delta', await titles());

  // ── 8. Rewrites and disconnecting ───────────────────────────────────
  // A password change reads the repo first like any write, so it is logged
  // with real counts: the records are the same, only the encryption moved.
  let n = (await log()).length;
  await page.evaluate(() => ghStore.rewriteEncryptedFiles(['books'])); await page.waitForTimeout(500);
  check('a rewrite that changes nothing sends and logs nothing', (await log()).length === n, String((await log()).length));
  await page.evaluate(async () => { ghStore.setPassword('pw'); await ghStore.rewriteEncryptedFiles(['books']); }); await page.waitForTimeout(500);
  l = await log();
  check('a password change is logged with real counts: no record changes',
    l.length === n + 1 && pick(l[0], 'added', 'changed', 'removed', 'after') === J({ added: 0, changed: 0, removed: 0, after: 3 }) && !('rewrite' in l[0]), J(l[0]));
  const kept = await page.evaluate(() => { ghStore.disconnect(); return ghStore.pushLog().length; });
  check('the log survives disconnecting, when it is most wanted', kept === l.length, String(kept));

  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
  process.exit(finish() ? 1 : 0);
})().catch(crash);
