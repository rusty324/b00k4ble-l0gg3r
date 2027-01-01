// A book's optional subtitle: filled by an ISBN, title or Audible lookup
// (Open Library, Google Books, Audnexus), edited in the book form, shown on the
// detail sheet and found by search, never on a card. It is one more field on a
// synced record: per-field stamps carry it, and a record without one (every
// book from before it) is unchanged. Titles that already hold a subtitle
// ("Dune: Deluxe Edition") are left alone, and still match the same book
// added as title + subtitle.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const b64 = s => Buffer.from(s).toString('base64');
const unb64 = s => Buffer.from(s, 'base64').toString('utf8');

const OL_ISBN = '9780062316097';   // Open Library has it, with a subtitle
const GB_ISBN = '9780525559474';   // only Google Books has it
const NO_SUB  = '9780593135204';   // Open Library, no subtitle
const ASIN    = 'B00ICN066A';

const OLD = [
  { id: 1700000000001, title: 'Dune: Deluxe Edition', author: 'Frank Herbert', status: 'read', formats: ['physical'] },
  { id: 1700000000002, title: 'Leviathan Wakes', author: 'James S. A. Corey', status: 'want', formats: ['ebook'] },
];

const json = (r, b) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: J(b) });
async function catalogues(ctx, asked) {
  await ctx.route('**/covers.openlibrary.org/**', r => r.abort());
  await ctx.route('**/openlibrary.org/**', r => {
    const u = r.request().url(); asked.push(u);
    if (u.includes('/api/books')) {
      const isbn = (u.match(/ISBN:(\d+)/) || [])[1];
      if (isbn === OL_ISBN) return json(r, { [`ISBN:${isbn}`]: { title: 'Sapiens', subtitle: 'A Brief History of Humankind', authors: [{ name: 'Yuval Noah Harari' }], subjects: [{ name: 'History' }] } });
      if (isbn === NO_SUB) return json(r, { [`ISBN:${isbn}`]: { title: 'Project Hail Mary', authors: [{ name: 'Andy Weir' }], subjects: [] } });
      return json(r, {});
    }
    if (u.includes('/search.json')) return json(r, { docs: [{ key: '/works/OL1W', title: 'Educated', subtitle: 'A Memoir', author_name: ['Tara Westover'], first_publish_year: 2018 }] });
    return r.fulfill({ status: 404, body: '' });
  });
  await ctx.route('**/www.googleapis.com/**', r => {
    const u = r.request().url(); asked.push(u);
    if (u.includes(GB_ISBN)) return json(r, { items: [{ volumeInfo: { title: 'The Midnight Library', subtitle: 'A Novel', authors: ['Matt Haig'], categories: ['Fiction'] } }] });
    return json(r, {});
  });
  await ctx.route('**/api.audnex.us/**', r => json(r, { asin: ASIN, title: 'Thinking, Fast and Slow', subtitle: 'Read by the Author',
    authors: [{ name: 'Daniel Kahneman' }], narrators: [{ name: 'Patrick Egan' }], genres: [] }));
}

// ── a fake GitHub data repo, for the sync checks ──────────────────────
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
async function syncDevice(browser, errors) {
  const ctx = await browser.newContext();
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('https://api.github.com/**', github);
  const page = await ctx.newPage(); page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    if (localStorage.getItem('myLibrary')) return;
    for (const k of ['myLibrary', 'mediaLibrary', 'bookWishlist', 'videoGames']) localStorage.setItem(k, '[]');
    localStorage.setItem('activeTab', 'books');
    localStorage.setItem('booklogger.datarepo', JSON.stringify({ owner: 'me', repo: 'data', branch: 'main' }));
    localStorage.setItem('booklogger.pat', 'ghp_test');
  });
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(1800);
  return { ctx, page };
}

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort());
  const asked = []; await catalogues(ctx, asked);
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => d.accept());
  await page.addInitScript(b => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify(b));
    for (const k of ['mediaLibrary', 'bookWishlist', 'videoGames']) localStorage.setItem(k, '[]');
    localStorage.setItem('activeTab', 'books'); localStorage.setItem('viewMode', 'card');
  }, OLD);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(800);
  const val = id => page.evaluate(id => document.getElementById(id).value, id);
  const pick = async q => {
    await page.fill('#f-ol', q); await page.waitForSelector('#ol-ac .ac-item', { timeout: 5000 });
    await page.locator('#ol-ac .ac-item').first().click(); await page.waitForTimeout(300);
  };

  // ── 1. Records from before the field ────────────────────────────────
  const old = await page.evaluate(() => JSON.parse(localStorage.getItem('myLibrary')));
  check('no stored record gains a subtitle key', old.every(b => !('subtitle' in b)), J(old));
  check('a title that already holds its subtitle is not split', await page.evaluate(() => books[0].title === 'Dune: Deluxe Edition' && !('subtitle' in books[0])));
  check('an empty subtitle is absence, not a value', await page.evaluate(() => !('subtitle' in normalizeBook({ id: 5, title: 'X', subtitle: '  ' }))));

  // ── 2. Lookups keep title and subtitle apart ────────────────────────
  const r = await page.evaluate(async i => Object.fromEntries(await Promise.all(i.map(async x => [x, await lookupISBN(x)]))), [OL_ISBN, GB_ISBN, NO_SUB]);
  check('Open Library: title and subtitle separate', r[OL_ISBN].title === 'Sapiens' && r[OL_ISBN].subtitle === 'A Brief History of Humankind', J(r[OL_ISBN]));
  check('Google Books: title and subtitle separate', r[GB_ISBN].title === 'The Midnight Library' && r[GB_ISBN].subtitle === 'A Novel', J(r[GB_ISBN]));
  check('no subtitle: an empty one', r[NO_SUB].title === 'Project Hail Mary' && r[NO_SUB].subtitle === '', J(r[NO_SUB]));
  // A cache entry from before: subtitle baked into the title, no subtitle key.
  const n0 = asked.length;
  const again = await page.evaluate(i => {
    const all = JSON.parse(localStorage.getItem(SCAN_CACHE_KEY) || '{}');
    const key = i;
    if (!all[key]) return { missing: Object.keys(all) };
    const d = all[key] && all[key].data;
    if (d && typeof d === 'object') { d.title = 'Sapiens: A Brief History of Humankind'; delete d.subtitle; }
    localStorage.setItem(SCAN_CACHE_KEY, JSON.stringify(all));
    return lookupISBN(i);
  }, OL_ISBN);
  check('a lookup cached before subtitles is asked again and comes back split',
    asked.length > n0 && again && again.title === 'Sapiens' && again.subtitle === 'A Brief History of Humankind', J(again));
  // Only this lookup's requests: the two books on the page look for their
  // covers on Open Library in the background, on a slow run as late as here.
  const forIsbn = () => asked.filter(u => u.includes(OL_ISBN));
  const n1 = forIsbn().length;
  await page.evaluate(i => lookupISBN(i), OL_ISBN);
  check('…and is cached again (no new requests)', n1 > 0 && forIsbn().length === n1, J(forIsbn().slice(n1)));

  // ── 3. The form ─────────────────────────────────────────────────────
  await page.click('#addBtn'); await page.waitForSelector('#modal.open');
  check('the add form has an empty Subtitle field on Details', await page.evaluate(() => {
    const el = document.getElementById('f-subtitle'); return !!el && el.value === '' && el.offsetParent !== null;
  }));
  await pick(OL_ISBN);
  check('an ISBN pick fills title and subtitle', (await val('f-title')) === 'Sapiens' && (await val('f-subtitle')) === 'A Brief History of Humankind',
    J([await val('f-title'), await val('f-subtitle')]));
  await pick(NO_SUB);
  check('a later pick without one clears the earlier pick\'s', (await val('f-title')) === 'Project Hail Mary' && (await val('f-subtitle')) === '');
  await pick('Educated memoir');
  check('a title search pick fills the subtitle', (await val('f-title')) === 'Educated' && (await val('f-subtitle')) === 'A Memoir');
  await pick(ASIN);
  check('an Audible pick fills it from Audnexus', (await val('f-title')) === 'Thinking, Fast and Slow' && (await val('f-subtitle')) === 'Read by the Author');
  await pick(OL_ISBN);
  await page.evaluate(() => saveBook()); await page.waitForTimeout(300);
  const saved = await page.evaluate(() => books.find(b => b.title === 'Sapiens'));
  check('Save stores the subtitle on the book', saved && saved.subtitle === 'A Brief History of Humankind', J(saved));
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('myLibrary')).find(b => b.title === 'Sapiens'));
  check('…and in the stored library', stored && stored.subtitle === 'A Brief History of Humankind');

  // Edit: shown, changed, cleared.
  await page.evaluate(id => openEditModal(id), saved.id);
  check('the edit form shows it', (await val('f-subtitle')) === 'A Brief History of Humankind');
  await page.fill('#f-subtitle', '  A Brief History  '); await page.evaluate(() => saveBook()); await page.waitForTimeout(200);
  check('an edit is saved trimmed', await page.evaluate(id => books.find(b => b.id === id).subtitle, saved.id) === 'A Brief History');
  await page.evaluate(id => openEditModal(id), OLD[1].id);
  check('a book without one opens with the field empty', (await val('f-subtitle')) === '');
  await page.evaluate(() => saveBook()); await page.waitForTimeout(200);
  check('saving it unchanged adds no subtitle key', await page.evaluate(id => !('subtitle' in JSON.parse(localStorage.getItem('myLibrary')).find(b => b.id === id)), OLD[1].id));

  // ── 4. Detail sheet yes, card no ────────────────────────────────────
  await page.evaluate(() => render()); await page.waitForTimeout(200);
  const cardText = await page.locator('#booksGrid .book-card', { hasText: 'Sapiens' }).innerText();
  check('the card does not show the subtitle', /Sapiens/.test(cardText) && !/Brief History/.test(cardText), cardText.replace(/\n/g, ' | '));
  await page.locator('#booksGrid .book-card', { hasText: 'Sapiens' }).locator('.book-title').click(); await page.waitForTimeout(200);
  const head = await page.evaluate(() => ({ title: document.getElementById('detailTitle').textContent,
    sub: document.querySelector('#detailModal .detail-subtitle')?.textContent }));
  check('the detail sheet shows it under the title', head.title === 'Sapiens' && head.sub === 'A Brief History', J(head));
  await page.keyboard.press('Escape'); await page.waitForTimeout(150);
  await page.evaluate(() => { document.getElementById('detailModal').classList.remove('open'); });
  await page.locator('#booksGrid .book-card', { hasText: 'Leviathan' }).locator('.book-title').click(); await page.waitForTimeout(200);
  check('a book without one has no subtitle line', await page.evaluate(() => !document.querySelector('#detailModal .detail-subtitle')));
  await page.evaluate(() => { document.getElementById('detailModal').classList.remove('open'); });

  // ── 5. Search ───────────────────────────────────────────────────────
  await page.fill('#searchInput', 'brief history'); await page.waitForTimeout(500);
  const found = await page.locator('#booksGrid .book-card').allInnerTexts();
  check('search finds a book by its subtitle', found.length === 1 && /Sapiens/.test(found[0]), J(found.map(t => t.split('\n')[0])));
  await page.fill('#searchInput', ''); await page.waitForTimeout(400);

  // ── 6. Duplicates: title + subtitle is the same as the baked title ──
  const dup = await page.evaluate(() => {
    const d = findDuplicate('books', { title: 'Dune', subtitle: 'Deluxe Edition', author: 'Frank Herbert', copies: [] });
    const plain = findDuplicate('books', { title: 'Dune', author: 'Frank Herbert', copies: [] });
    const near = dupScore('books', { title: 'Dune', author: 'Frank Herbert' }, books.find(b => b.title === 'Dune: Deluxe Edition'));
    return { d: d && d.title, plain: plain && plain.title, near };
  });
  check('"Dune" + "Deluxe Edition" is the existing "Dune: Deluxe Edition"', dup.d === 'Dune: Deluxe Edition', J(dup));
  check('bare "Dune" stays a near-miss, as before', dup.plain === null && dup.near.why.includes('subtitle differs'), J(dup));
  await page.click('#addBtn'); await page.waitForSelector('#modal.open');
  await page.fill('#f-title', 'Dune'); await page.fill('#f-author', 'Frank Herbert'); await page.fill('#f-subtitle', 'Deluxe Edition'); await page.waitForTimeout(600);
  check('the add form warns about it once the subtitle is typed', await page.evaluate(() => !document.getElementById('f-dup').hidden));
  await page.evaluate(() => closeModal());

  // ── 7. Merging two books keeps a subtitle from either ───────────────
  const merged = await page.evaluate(() => {
    const a = normalizeBook({ id: 11, title: 'Educated', author: 'Tara Westover', status: 'want', formats: ['ebook'] });
    const b = normalizeBook({ id: 12, title: 'Educated', subtitle: 'A Memoir', author: 'Tara Westover', status: 'read', formats: ['physical'] });
    return mergeRecords('books', a, [b]).subtitle;
  });
  check('merging duplicates fills a blank subtitle from the other copy', merged === 'A Memoir', J(merged));
  await ctx.close();

  // ── 8. Sync: a field like any other ─────────────────────────────────
  remote[PATH] = { sha: 'r1', text: J(OLD, null, 2) };
  const e2 = [];
  const d1 = await syncDevice(browser, e2), d2 = await syncDevice(browser, e2);
  check('both devices start with the repo\'s books', await d1.page.evaluate(() => books.length) === 2 && await d2.page.evaluate(() => books.length) === 2);
  const L = OLD[1].id;
  await d1.page.evaluate(id => { books.find(b => b.id === id).subtitle = 'The Expanse, Book One'; save(); }, L); await d1.page.waitForTimeout(1200);
  check('a subtitle added on one device reaches the repo, stamped', remoteBook(L).subtitle === 'The Expanse, Book One' && remoteBook(L)._ts?.subtitle > 0, J(remoteBook(L)));
  // Device 2 has not refreshed: its copy has no subtitle.
  await d2.page.evaluate(id => { books.find(b => b.id === id).status = 'read'; save(); }, L); await d2.page.waitForTimeout(1500);
  const after = remoteBook(L);
  check('another device\'s edit to another field keeps the subtitle', after.subtitle === 'The Expanse, Book One' && after.status === 'read', J(after));
  check('…and that device now has it', await d2.page.evaluate(id => books.find(b => b.id === id).subtitle, L) === 'The Expanse, Book One');
  await d2.page.evaluate(id => { delete books.find(b => b.id === id).subtitle; save(); }, L); await d2.page.waitForTimeout(1500);
  check('clearing it removes it from the repo', !('subtitle' in remoteBook(L)), J(remoteBook(L)));
  await d1.page.evaluate(() => ghStore.refresh()); await d1.page.waitForTimeout(800);
  check('…and from the other device after a refresh', await d1.page.evaluate(id => !('subtitle' in books.find(b => b.id === id)), L));
  check('a book nobody gave a subtitle has none in the repo', !('subtitle' in remoteBook(OLD[0].id)) && remoteBook(OLD[0].id).title === 'Dune: Deluxe Edition');
  await d1.ctx.close(); await d2.ctx.close();

  const all = [...errors, ...e2];
  check('no page errors', all.length === 0, all.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
