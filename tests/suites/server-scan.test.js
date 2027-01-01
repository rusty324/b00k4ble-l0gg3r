// The Server scan view (js/app/server-scan.js): it reads the media server's
// scan results from <folder>/scan/ in the data repo, imports new titles the
// way an import file does, and writes your answers about titles the scan
// matched wrongly to scan/matches.json, merging with what is already there.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const b64 = s => Buffer.from(s).toString('base64');
const unb64 = s => Buffer.from(s, 'base64').toString('utf8');

const DUNE = { id: 1700000000001, title: 'Dune', author: 'Frank Herbert', status: 'read', copies: [{ id: 'c1', format: 'ebook' }] };
const DESERT = { id: 1700000000002, title: 'Desert Solitaire: A Season in the Wilderness', author: 'Edward Abbey', status: 'read', copies: [{ id: 'c2', format: 'audio' }] };
const GONE = { id: 1700000000003, title: 'The Left Hand of Darkness', author: 'Ursula K. Le Guin', status: 'read', copies: [{ id: 'c3', format: 'audio' }] };
const PAPER = { id: 1700000000004, title: 'Desert Solitaire (paperback)', author: 'Edward Abbey', status: 'read', copies: [{ id: 'c4', format: 'physical' }] };
const HEAT = { id: 1700000000101, title: 'HEAT', type: 'movie', year: '1995', status: 'watched', rating: 0, copies: [{ format: 'bluray' }] };
const ALIEN = { id: 1700000000102, title: 'Alien', type: 'movie', year: '1979', status: 'watched', rating: 0, copies: [{ format: 'digital' }] };
const rec = (id, title, author, format) => ({ id, title, author, status: 'want', rating: 0, copies: [{ format }] });
const REPORT = {
  scannedAt: '2026-12-31T03:30:00Z',
  newBooks: [rec(9001, 'Project Hail Mary', 'Andy Weir', 'audio'), rec(9002, 'Klara and the Sun', 'Kazuo Ishiguro', 'ebook'),
             rec(9003, 'Desert Solitaire', 'Edward Abbey', 'audio'), rec(9004, 'Left Hand of Darkness (Unabridged)', 'Ursula Le Guin', 'audio')],
  maybeAlreadyInApp: [
    { record: rec(9005, 'Dune: Deluxe Edition', 'Frank Herbert', 'audio'), inApp: { id: DUNE.id, title: 'Dune', author: 'Frank Herbert' } },
    { record: rec(9006, 'Dune Messiah', 'Frank Herbert', 'ebook'), inApp: { id: DUNE.id, title: 'Dune', author: 'Frank Herbert' } },
    { record: rec(9007, 'Children of Dune', 'Frank Herbert', 'ebook'), inApp: { id: DUNE.id, title: 'Dune', author: 'Frank Herbert' } },
  ],
  newMedia: [{ id: 9101, title: 'Heat', type: 'movie', year: '1996', status: 'want', rating: 0, copies: [{ format: 'digital' }] },
             { id: 9102, title: 'Arrival', type: 'movie', year: '2016', status: 'want', rating: 0, copies: [{ format: 'digital' }] }],
  // An older scanner also listed titles held only on paper or on disc.
  booksNotOnServer: [{ id: GONE.id, title: GONE.title, author: GONE.author, recordedAs: ['audio'] }, { id: PAPER.id, title: PAPER.title, author: PAPER.author, recordedAs: [] }],
  mediaNotOnServer: [{ id: ALIEN.id, title: 'Alien', type: 'movie', year: '1979' }, { id: HEAT.id, title: 'HEAT', type: 'movie', year: '1995' }],
  bookCopiesToAdd: [{ id: DUNE.id, title: 'Dune', author: 'Frank Herbert', add: ['audio'], files: [] }],
  identifiersToAdd: [], seasonsToAdd: [], needsALook: [],
  // Everything on the server, matched or not.
  scannedBooks: [{ title: 'Project Hail Mary', author: 'Andy Weir', formats: ['audio'] }, { title: 'Dune', author: 'Frank Herbert', formats: ['ebook'] },
                 { title: 'Left Hand of Darkness (Unabridged)', author: 'Ursula Le Guin', formats: ['audio'] },
                 { title: 'Darkness, Left Hand Of', author: 'Le Guin', formats: ['audio'] }],
  scannedMedia: [{ title: 'Heat', type: 'movie', year: '1996' }, { title: 'Alien (Director\'s Cut)', type: 'movie', year: '1979' }],
};

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext();
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  const remote = {}; const puts = []; let n = 0; let conflictOnce = null; let failWrites = false;
  await ctx.route('https://api.github.com/**', async r => {
    const req = r.request();
    const m = new URL(req.url()).pathname.match(/^\/repos\/[^/]+\/[^/]+(?:\/contents\/(.+))?$/);
    if (m && !m[1]) return r.fulfill({ status: 200, contentType: 'application/json', body: '{"private":true}' });
    const path = m ? decodeURIComponent(m[1]) : '';
    if (req.method() === 'GET') {
      const f = remote[path];
      return f ? r.fulfill({ status: 200, contentType: 'application/json', body: J({ sha: f.sha, content: b64(f.text) }) })
               : r.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"Not Found"}' });
    }
    if (failWrites) return r.fulfill({ status: 503, contentType: 'application/json', body: '{"message":"Service Unavailable"}' });
    const body = JSON.parse(req.postData());
    // Someone else writes the file between this device's read and its write.
    if (conflictOnce && path === conflictOnce.path) { const c = conflictOnce; conflictOnce = null; remote[path] = { sha: 'theirs', text: c.text }; }
    if ((remote[path] && body.sha !== remote[path].sha) || (!remote[path] && body.sha)) return r.fulfill({ status: 409, contentType: 'application/json', body: '{"message":"does not match"}' });
    const sha = 's' + (++n); remote[path] = { sha, text: unb64(body.content) }; puts.push(path);
    return r.fulfill({ status: 201, contentType: 'application/json', body: J({ content: { sha } }) });
  });
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(([bks, med]) => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify(bks));
    localStorage.setItem('mediaLibrary', JSON.stringify(med));
    for (const k of ['bookWishlist', 'videoGames']) localStorage.setItem(k, '[]');
  }, [[DUNE, DESERT, GONE, PAPER], [HEAT, ALIEN]]);
  const open = async () => { await page.evaluate(() => openServerScan()); await page.waitForTimeout(400); };
  const text = sel => page.locator(sel).innerText().catch(() => '');
  const rows = () => page.$$eval('#serverScanBody li[data-key]', ls => ls.map(l => l.dataset.key).filter(k => !/^(copies|ids|differ):/.test(k)));   // the lists of answers, not of fixes
  const row = key => page.locator(`#serverScanBody li[data-key="${key}"]`);
  const matches = () => remote['data/scan/matches.json'] ? JSON.parse(remote['data/scan/matches.json'].text) : null;
  const pick = async (key, button, q, hit) => {
    await row(key).getByRole('button', { name: button }).click();
    await page.fill('#serverScanSearch', q);
    await page.locator('#serverScanHits button', { hasText: hit }).first().click();
    await page.waitForTimeout(400);
  };

  // ── 1. Without sync, it says so ─────────────────────────────────────
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(600);
  check('the ⋯ menu has a Server scan entry', await page.locator('#settingsServerScanBtn').count() === 1);
  await open();
  check('without sync set up, it says the results need sync', /needs sync set up/.test(await text('#serverScanError')), await text('#serverScanBody'));

  // ── 2. Sync, but no scan yet ────────────────────────────────────────
  await page.evaluate(() => {
    localStorage.setItem('booklogger.datarepo', JSON.stringify({ owner: 'me', repo: 'data', branch: 'main' }));
    localStorage.setItem('booklogger.pat', 'ghp_test');
  });
  await page.reload(); await page.waitForTimeout(900);
  await open();
  check('with no report yet, it names the file the server writes', /No scan results yet[\s\S]*data\/scan\/report\.json/.test(await text('#serverScanError')), await text('#serverScanBody'));

  // ── 3. The report's lists ───────────────────────────────────────────
  remote['data/scan/report.json'] = { sha: 'r1', text: J(REPORT, null, 2) };
  await open();
  const k0 = await rows();
  check('every new, maybe and missing title is a row', k0.length === 4 + 3 + 2 + 1 + 1, J(k0));
  check('a book held only on paper and a film held only on Blu-ray are not listed as missing from the server',
    !k0.some(k => k.includes(String(PAPER.id)) || k.includes(String(HEAT.id))), J(k0));
  check('the scan time and the fixes list are shown', /Scanned/.test(await text('#serverScanBody')) && /Copies to add to books you have \(1\)/.test(await text('#serverScanBody')));

  // On a phone every button shows its whole label and keeps its distance.
  const desktop = page.viewportSize();
  // Every list open: what is folded has no dependable size (WebKit skips its layout).
  await page.evaluate(() => document.querySelectorAll('#serverScanBody .ss-list').forEach(d => { d.open = true; }));
  for (const width of [320, 393]) {
    await page.setViewportSize({ width, height: 852 }); await page.waitForTimeout(100);
    const bad = await page.evaluate(() => {
      document.getAnimations().forEach(a => a.finish());   // .btn animates its size: measure where it ends up
      const out = [];
      for (const b of document.querySelectorAll('#serverScanBody .ss-list .btn')) {
        const r = document.createRange(); r.selectNodeContents(b);
        const t = r.getBoundingClientRect(), box = b.getBoundingClientRect();
        if (t.left < box.left + 4 || t.right > box.right - 4) out.push(`${b.textContent}: label cut off`);
        const list = b.closest('.ss-list').getBoundingClientRect();
        if (box.left < list.left - 1 || box.right > list.right + 1) out.push(`${b.textContent}: outside the list`);
      }
      for (const row of document.querySelectorAll('#serverScanBody .ss-row')) {
        const kids = [...row.children].map(k => [k.textContent, k.getBoundingClientRect()]);
        kids.forEach(([an, a], i) => kids.slice(i + 1).forEach(([bn, b]) => {
          const gap = Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom);
          if (gap < 7.5) out.push(`${an} / ${bn}: ${gap}px apart`);
        }));
      }
      return out;
    });
    check(`at ${width}px no button is squashed, cut off or crowded`, bad.length === 0, J(bad));
  }
  await page.setViewportSize(desktop);

  // ── 4. Import one new book ──────────────────────────────────────────
  await row('new:project hail mary').getByRole('button', { name: 'Import', exact: true }).click();
  await page.waitForTimeout(900);
  const lib = await page.evaluate(() => books.map(b => b.title));
  check('Import adds the book to the library', lib.includes('Project Hail Mary') && lib.length === 5, J(lib));
  check('…and it syncs like any other edit', /Project Hail Mary/.test(remote['data/books.json']?.text || ''));
  check('…and its row is gone', !(await rows()).includes('new:project hail mary'));
  check('Import touches nothing in scan/', !puts.some(p => p.startsWith('data/scan/')), J(puts));

  // ── 5. "Already in library…" on a new book ──────────────────────────
  await pick('new:desert solitaire', 'Already in library…', 'abbey', 'Desert Solitaire: A Season');
  let M = matches();
  check('picking the library book writes "same" to scan/matches.json with its id',
    M && M.same['Desert Solitaire'] === DESERT.id && Array.isArray(M.different) && M.sameMedia && typeof M.sameMedia === 'object', J(M));
  check('…the row is hidden, and nothing was imported', !(await rows()).includes('new:desert solitaire') && (await page.evaluate(() => books.length)) === 5);

  // ── 6. Maybe rows: same, different, different + import ──────────────
  await row('maybe:dune: deluxe edition').getByRole('button', { name: 'Same book' }).click(); await page.waitForTimeout(400);
  await row('maybe:dune messiah').getByRole('button', { name: 'Not the same', exact: true }).click(); await page.waitForTimeout(400);
  // Someone edits matches.json on GitHub between this device's read and write.
  const before = matches();
  conflictOnce = { path: 'data/scan/matches.json', text: J({ ...before, different: [...before.different, 'Typed On GitHub'] }) };
  await row('maybe:children of dune').getByRole('button', { name: 'Not the same, import' }).click(); await page.waitForTimeout(900);
  M = matches();
  check('"Same book" records the app id the scan guessed', M.same['Dune: Deluxe Edition'] === DUNE.id, J(M));
  check('"Not the same" records the title as different', M.different.includes('Dune Messiah'));
  check('an answer written while the file changed elsewhere is merged, not lost either way',
    M.different.includes('Children of Dune') && M.different.includes('Typed On GitHub') && M.same['Desert Solitaire'] === DESERT.id, J(M));
  check('"Not the same, import" also imports it', (await page.evaluate(() => books.map(b => b.title))).includes('Children of Dune'));
  check('all three maybe rows are gone', !(await rows()).some(k => k.startsWith('maybe:')), J(await rows()));

  // ── 7. A missing book is on the server under another name ───────────
  await row(`missingBook:the left hand of darkness#${GONE.id}`).getByRole('button', { name: 'On the server as…' }).click();
  await page.fill('#serverScanSearch', 'darkness');
  const hits = await page.$$eval('#serverScanHits button', bs => bs.map(b => b.textContent));
  check('"On the server as…" searches every title on the server, not only the unmatched ones',
    hits.some(h => /Darkness, Left Hand Of/.test(h)) && hits.some(h => /Left Hand of Darkness \(Unabridged\)/.test(h)), J(hits));
  await page.locator('#serverScanHits button', { hasText: 'Darkness, Left Hand Of' }).click(); await page.waitForTimeout(400);
  M = matches();
  check('picking a title the scan did not list maps it to the missing book', M.same['Darkness, Left Hand Of'] === GONE.id, J(M));
  check('…and hides the missing row', !(await rows()).includes(`missingBook:the left hand of darkness#${GONE.id}`), J(await rows()));

  // ── 8. Films ────────────────────────────────────────────────────────
  await pick('newMedia:heat', 'Already in library…', 'heat', 'HEAT');
  await pick(`missingMedia:alien#${ALIEN.id}`, 'On the server as…', 'director', "Alien (Director's Cut)");
  M = matches();
  check('film answers go to "sameMedia", not the book answers', M.sameMedia.Heat === HEAT.id && M.sameMedia["Alien (Director's Cut)"] === ALIEN.id && !('Heat' in M.same), J(M));

  // ── 9. Hidden until the next scan ───────────────────────────────────
  await page.evaluate(() => closeServerScan()); await open();
  const left = await rows();
  check('reopened, only the unanswered rows are left', J(left) === J(['new:klara and the sun', 'new:left hand of darkness (unabridged)', 'newMedia:arrival']), J(left));
  await page.getByRole('button', { name: 'Import all (2)' }).click(); await page.waitForTimeout(300);
  await row('newMedia:arrival').getByRole('button', { name: 'Import', exact: true }).click(); await page.waitForTimeout(300);
  check('…a copy still to add is not "nothing to sort out"', await page.locator('#serverScanClear').count() === 0 && await page.locator('#ssAddCopies').count() === 1);
  await page.evaluate(() => applyServerScanFix('copies')); await page.waitForTimeout(300);
  check('with everything sorted, it says so', /Nothing to sort out/.test(await text('#serverScanClear')));
  remote['data/scan/report.json'] = { sha: 'r2', text: J({ ...REPORT, scannedAt: '2027-01-01T03:30:00Z' }) };
  await page.evaluate(() => closeServerScan()); await open();
  check('a new scan shows its own lists again', (await rows()).length === k0.length);

  // ── 10. A failed write says so and hides nothing ────────────────────
  failWrites = true;
  await pick('new:klara and the sun', 'Already in library…', 'dune', 'Dune');
  check('when GitHub refuses the write, the answer is reported as not saved', /Not saved/.test(await text('#serverScanNote')), await text('#serverScanNote'));
  check('…and the row stays', (await rows()).includes('new:klara and the sun'));
  failWrites = false;

  // ── 11. A bad matches.json is not overwritten ───────────────────────
  remote['data/scan/matches.json'] = { sha: 'bad', text: '["not", "an object"]' };
  await row('new:klara and the sun').getByRole('button', { name: 'Already in library…' }).click();
  await page.fill('#serverScanSearch', 'dune');
  await page.locator('#serverScanHits button', { hasText: 'Dune' }).first().click(); await page.waitForTimeout(400);
  check('a matches.json that is not an object is left alone, and the reason shown',
    remote['data/scan/matches.json'].text === '["not", "an object"]' && /not a JSON object/.test(await text('#serverScanNote')), await text('#serverScanNote'));

  // ── 12. A newer scanner: formats, server ids, suggestions ───────────
  delete remote['data/scan/matches.json'];
  await page.evaluate(() => { const b = books.find(x => x.title === 'The Left Hand of Darkness'); b.copies.push({ id: 'c9', format: 'ebook' }); });
  const entry = (serverId, title, author, formats, inApp) => ({ serverId, title, author, formats, ...(inApp ? { inApp } : {}) });
  remote['data/scan/report.json'] = { sha: 'r3', text: J({ ...REPORT, scannedAt: '2027-01-02T03:30:00Z', mediaNotOnServer: REPORT.mediaNotOnServer.slice(0, 1),
    maybeAlreadyInApp: [], newMedia: [], newBooks: [{ ...rec(9104, 'Lefthand Darkness', 'Le Guin', 'audio'), serverIds: ['abs:lh'] }, { ...rec(9105, 'Solaris', 'Lem', 'ebook'), serverIds: ['calibre:sol'] }],
    booksNotOnServer: [{ id: GONE.id, title: GONE.title, author: GONE.author, recordedAs: ['audio', 'ebook'], missing: ['audio', 'ebook'], suggest: ['abs:lh'] },
      { id: DESERT.id, title: DESERT.title, author: DESERT.author, recordedAs: ['audio', 'ebook'], missing: ['audio'], found: { ebook: ['Desert Solitaire'] } }],
    scannedBooks: [entry('abs:dune', 'Dune', 'Frank Herbert', ['audio'], DUNE.id), entry('calibre:dune', 'Dune', 'Frank Herbert', ['ebook'], DUNE.id),
      entry('abs:lh', 'Lefthand Darkness', 'Le Guin', ['audio']), entry('calibre:lh', 'LHOD', 'Le Guin', ['ebook']), entry('calibre:sol', 'Solaris', 'Lem', ['ebook'])] }) };
  await page.evaluate(() => closeServerScan()); await open();
  const gk = `missingBook:the left hand of darkness#${GONE.id}`, dk = `missingBook:${DESERT.title.toLowerCase()}#${DESERT.id}`;
  check('a missing book says which formats, and one with a format found is listed apart, saying as what',
    /No audiobook or ebook found/.test(await row(gk).innerText()) && /No audiobook found · ebook found as “Desert Solitaire”/.test(await page.locator('#ssHalfBooks').innerText()),
    await text('#serverScanBody'));
  await row(gk).getByRole('button', { name: /Lefthand Darkness/ }).click(); await page.waitForTimeout(400);
  M = matches();
  check('a tap on a suggestion answers by server id', M.same['abs:lh'] === GONE.id && !('Lefthand Darkness' in M.same), J(M));
  check('…its "new" row goes, and the book stays listed for the other format',
    !(await rows()).includes('new:lefthand darkness') && /No ebook found/.test(await row(gk).innerText().catch(() => '')), J(await rows()));
  await row(gk).getByRole('button', { name: 'On the server as…' }).click();
  const order = await page.$$eval('#serverScanHits button', bs => bs.map(b => b.textContent));
  check('the search offers entries in the missing format first, unmatched before matched',
    /LHOD/.test(order[0]) && /Solaris/.test(order[1]) && /Dune.*ebook/.test(order[2]) && /Dune.*audiobook/.test(order[3]), J(order));
  await page.locator('#serverScanHits button', { hasText: 'LHOD' }).click(); await page.waitForTimeout(400);
  check('the last format answered, the row goes', matches().same['calibre:lh'] === GONE.id && !(await rows()).includes(gk));
  await row(dk).getByRole('button', { name: 'Not on the server' }).click(); await page.waitForTimeout(400);
  await row(`missingMedia:alien#${ALIEN.id}`).getByRole('button', { name: 'Not on the server' }).click(); await page.waitForTimeout(400);
  M = matches();
  check('"Not on the server" is saved for later scans, for the missing format only',
    J(M.notOnServer) === J({ [DESERT.id]: ['audio'] }) && J(M.notOnServerMedia) === J([ALIEN.id]) && !(await rows()).includes(dk), J(M));
  await row('new:solaris').getByRole('button', { name: 'Import', exact: true }).click(); await page.waitForTimeout(300);
  check('an imported book does not carry the server ids', await page.evaluate(() => { const b = books.find(x => x.title === 'Solaris'); return !!b && !('serverIds' in b); }));

  // ── 13. Copies, ISBNs and ASINs: add, differ, undo ──────────────────
  await page.evaluate(() => {
    const mk = (id, title, copies) => normalizeBook({ id, title, author: 'A. Uthor', status: 'want', copies });
    books = [...books, mk(501, 'Equal Rites', [{ format: 'ebook' }]), mk(502, 'Sourcery', [{ format: 'ebook', isbn: '111' }]),
      mk(503, 'Eversion', [{ format: 'ebook' }]), mk(504, 'Diff One', [{ format: 'ebook', isbn: '9780804429573' }]), mk(505, 'Diff Two', [{ format: 'audio', asin: 'B000000001' }]),
      mk(506, 'Diff Ten', [{ format: 'ebook', isbn: '0441569595' }])];
    save();
  });
  const diff = (id, format, kind, app, server) => ({ id, title: 't', author: 'a', format, kind, app, server });
  remote['data/scan/report.json'] = { sha: 'r4', text: J({ scannedAt: '2027-01-03T03:30:00Z', scannedBooks: [],
    bookCopiesToAdd: [{ id: 501, title: 'Equal Rites', add: ['audio'], ids: { audio: { asin: 'B00EQUAL01' } }, narrator: 'Indira Varma', files: ['audiobooks/x'] }, { id: 502, title: 'Sourcery', add: ['audio'], ids: {}, files: [] },
      { id: 999, title: 'Gone since', add: ['audio'], ids: {}, files: [] }],
    identifiersToAdd: [{ id: 503, title: 'Eversion', format: 'ebook', isbn: '9780316462822' }, { id: 502, title: 'Sourcery', format: 'ebook', isbn: '9999999999999' }],
    identifiersDiffer: [diff(504, 'ebook', 'isbn', '9780804429573', '9780441013593'), diff(505, 'audio', 'asin', 'B000000001', 'B000000002'), diff(506, 'ebook', 'isbn', '0441569595', '9780441569595')] }) };
  await page.evaluate(() => closeServerScan()); await open();
  const copiesOf = id => page.evaluate(id => books.find(b => b.id === id).copies, id);
  const count = id => page.locator(`#${id} li[data-key]`).count();
  check('rows are checked against the library: a book since deleted, a number since filled and an equal ISBN-10 are not listed',
    J([await count('ssAddCopies'), await count('ssAddIds'), await count('ssDiffIds')]) === J([2, 1, 2]), await text('#serverScanBody'));
  for (const id of ['ssAddCopies', 'ssAddIds', 'ssDiffIds']) await page.locator(`#${id} > summary`).click();
  await row('copies:501:audio').getByRole('button', { name: 'Add', exact: true }).click();
  let c501 = await copiesOf(501);
  check('Add records the copy with its ASIN and narrator, beside the one there', c501.length === 2 && c501[0].format === 'ebook' &&
    c501[1].format === 'audio' && c501[1].asin === 'B00EQUAL01' && c501[1].narrator === 'Indira Varma' && !!c501[1].id, J(c501));
  check('…its row goes, and the list stays open', await count('ssAddCopies') === 1 && await page.locator('#ssAddCopies').evaluate(d => d.open));
  await page.locator('#serverScanNote').getByRole('button', { name: 'Undo' }).click();
  check('Undo takes the copy back out, and the row returns', (await copiesOf(501)).length === 1 && await count('ssAddCopies') === 2);
  await page.getByRole('button', { name: 'Add all (2)' }).click();
  check('Add all adds every copy', (await copiesOf(501)).length === 2 && (await copiesOf(502)).length === 2 && await count('ssAddCopies') === 0);
  await page.locator('#serverScanNote').getByRole('button', { name: 'Undo' }).click();
  check('…and one Undo takes them all back', (await copiesOf(501)).length === 1 && (await copiesOf(502)).length === 1);
  await row('ids:503:ebook').getByRole('button', { name: 'Add', exact: true }).click();
  check('an ISBN is added to the copy it belongs to', J((await copiesOf(503)).map(c => c.isbn)) === J(['9780316462822']) && await count('ssAddIds') === 0);
  check('a difference shows both numbers', /Yours: 9780804429573\s+Server: 9780441013593/.test(await row('differ:504:ebook:isbn:9780441013593').innerText()));
  await row('differ:504:ebook:isbn:9780441013593').getByRole('button', { name: 'Use server’s' }).click();
  check('"Use server\'s" replaces the number', (await copiesOf(504))[0].isbn === '9780441013593' && await count('ssDiffIds') === 1);
  await row('differ:505:audio:asin:B000000002').getByRole('button', { name: 'Keep mine' }).click(); await page.waitForTimeout(400);
  check('"Keep mine" changes nothing and is saved for later scans', (await copiesOf(505))[0].asin === 'B000000001' &&
    J(matches().keepIds) === J({ 505: ['asin:B000000002'] }) && await count('ssDiffIds') === 0, J(matches()));
  await page.waitForTimeout(900);
  check('the changes sync', /9780441013593/.test(remote['data/books.json'].text));

  await page.keyboard.press('Escape');
  check('Escape closes it', !(await page.evaluate(() => document.getElementById('serverScanModal').classList.contains('open'))));
  check('no page errors', errors.length === 0, J(errors));
  await browser.close();
  process.exit(finish() ? 1 : 0);
})().catch(crash);
