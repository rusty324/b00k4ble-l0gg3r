// Look up a book from a shared Kindle link (js/scanner/book-search.js): the
// ASIN is read from the query string Kindle's Share uses (and from store-page
// paths, and out of a sentence around the link); Open Library is asked for
// it; a hit fills the form with an e-book copy and a Kindle link; a miss still
// files the ASIN and link; short a.co links say why they cannot be read. An
// Audible link still fills its ownership link (as a pill). Both services are
// faked here — no request leaves the page.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const ASIN = 'B08GB58KD5';
const KSHARE = `https://read.amazon.com/kp/kshare?asin=${ASIN}&id=abcDEF123`;

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route(/covers\.openlibrary/, r => r.abort());
  const calls = { ol: [], aud: [] };
  let olDocs = [{ key: '/works/OL1W', title: 'Project Hail Mary', author_name: ['Andy Weir'], first_publish_year: 2021, isbn: ['9780593135204'] }];
  let audHit = true;
  const cors = { 'access-control-allow-origin': '*', 'content-type': 'application/json' };
  await ctx.route(/openlibrary\.org\/search\.json/, r => { calls.ol.push(decodeURIComponent(r.request().url())); r.fulfill({ status: 200, headers: cors, body: J({ docs: olDocs }) }); });
  await ctx.route(/openlibrary\.org\/works/, r => r.fulfill({ status: 200, headers: cors, body: J({ subjects: ['Science fiction'] }) }));
  await ctx.route(/api\.audnex\.us/, r => { calls.aud.push(r.request().url());
    if (!audHit) return r.fulfill({ status: 404, headers: cors, body: '{}' });
    r.fulfill({ status: 200, headers: cors, body: J({ title: 'Dungeon Crawler Carl', authors: [{ name: 'Matt Dinniman' }], narrators: [{ name: 'Jeff Hays' }], releaseDate: '2020-10-01', asin: 'B08J3SRN3X', genres: [] }) }); });
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', '[]'); for (const k of ['mediaLibrary', 'videoGames', 'bookWishlist']) localStorage.setItem(k, '[]');
    localStorage.setItem('activeTab', 'books');
  });
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(800);

  // ── 1. Reading the ASIN ────────────────────────────────────────────
  const u = await page.evaluate(() => ({
    kshare: asinFromUrl('https://read.amazon.com/kp/kshare?asin=B08GB58KD5&id=abc'),
    caps: asinFromUrl('https://read.amazon.com/kp/embed?ASIN=B08GB58KD5'),
    dp: asinFromUrl('https://www.amazon.co.uk/Project-Hail-Mary/dp/B08GB58KD5/ref=sr_1_1?crid=x'),
    prose: asinFromUrl('Check out Project Hail Mary on Kindle: https://read.amazon.com/kp/kshare?asin=B08GB58KD5&id=abc'),
    audible: asinFromUrl('https://www.audible.com/pd/Dune-Audiobook/B0036I54I6?qid=1'),
    other: asinFromUrl('https://www.goodreads.com/book/show/58613494'),
    kinds: ['https://read.amazon.com/kp/kshare?asin=B08GB58KD5', 'https://www.amazon.com/dp/B08GB58KD5', 'https://www.audible.com/pd/B0036I54I6', 'https://example.com'].map(x => amazonLinkKind(x)),
    short: [isShortAmazonLink('https://a.co/d/abc123'), isShortAmazonLink('see https://amzn.to/3xyz'), isShortAmazonLink('https://www.amazon.com/dp/B08GB58KD5')],
  }));
  check('the ASIN is read from Kindle\'s ?asin= (any case), from /dp/ paths, from inside a sentence, and from Audible links',
    u.kshare === ASIN && u.caps === ASIN && u.dp === ASIN && u.prose === ASIN && u.audible === 'B0036I54I6', J(u));
  check('another site\'s link has none', u.other === null);
  check('links are told apart: Kindle reader, store page, Audible', J(u.kinds) === J(['kindle', 'amazon', 'audible', null]), J(u.kinds));
  check('short Amazon links are recognised', J(u.short) === J([true, true, false]));

  // ── 2. A shared Kindle link that Open Library knows ────────────────
  await page.click('#addBtn'); await page.waitForSelector('#modal.open');
  const lookup = async text => { await page.fill('#f-ol', ''); await page.fill('#f-ol', text); await page.waitForTimeout(900); };
  await lookup(`Check out Project Hail Mary on Kindle: ${KSHARE}`);
  check('Open Library is asked for the Kindle id; Audible is not (it is a Kindle link)', calls.ol.some(c => c.includes(`id_amazon:${ASIN}`)) && calls.aud.length === 0, J(calls));
  check('the result is the book, badged Kindle', /Project Hail Mary/.test(await page.textContent('#ol-ac')) && /Kindle/.test(await page.textContent('#ol-ac .src-badge')));
  await page.mouse.move(0, 0); await page.evaluate(() => olPick(0)); await page.waitForTimeout(300);
  const copies = await page.evaluate(() => bookCopiesForSave());
  check('picking it fills the title and author', await page.inputValue('#f-title') === 'Project Hail Mary' && await page.inputValue('#f-author') === 'Andy Weir');
  check('…puts the ASIN on an e-book copy (not a print copy)', J(copies.map(c => [c.format, c.asin || ''])) === J([['ebook', ASIN]]) || copies.some(c => c.format === 'ebook' && c.asin === ASIN), J(copies));
  check('…and adds a Kindle link as a pill', J(await page.evaluate(() => [..._linkPills.f])) === J([`https://read.amazon.com/?asin=${ASIN}`]) &&
    /Kindle/.test(await page.textContent('#f-links-pills')));
  check('…and the genre follows from the work', await page.evaluate(() => (_genrePills['f-genre'] || []).length > 0));
  await page.evaluate(() => closeModal());

  // ── 3. A Kindle link nothing knows: the ASIN and link are still filed ──
  olDocs = [];
  await page.click('#addBtn'); await page.waitForSelector('#modal.open');
  await page.fill('#f-title', 'My own title');
  await lookup(KSHARE);
  check('no match offers a result that says what it will do', /Kindle book B08GB58KD5/.test(await page.textContent('#ol-ac')) && /adds its ASIN and link/.test(await page.textContent('#ol-ac')), await page.textContent('#ol-ac'));
  await page.evaluate(() => olPick(0)); await page.waitForTimeout(200);
  const c2 = await page.evaluate(() => bookCopiesForSave());
  check('picking it files the ASIN on an e-book copy and the Kindle link, keeping the typed title',
    c2.some(c => c.format === 'ebook' && c.asin === ASIN) && await page.evaluate(() => _linkPills.f.length) === 1 && await page.inputValue('#f-title') === 'My own title');
  check('…and says to type the title and author', /Type the title and author/.test(await page.textContent('#olHint')));
  await page.evaluate(() => closeModal());

  // ── 4. A store page might be an audiobook: Audible is asked too ─────
  olDocs = [];
  calls.ol.length = 0; calls.aud.length = 0;
  await page.click('#addBtn'); await page.waitForSelector('#modal.open');
  await lookup('https://www.amazon.com/dp/B08J3SRN3X?ref=x');
  check('a store link asks both Open Library and Audible', calls.ol.length >= 1 && calls.aud.length >= 1, J(calls));
  check('…and an Audible hit is badged Audible', /Dungeon Crawler Carl/.test(await page.textContent('#ol-ac')) && /Audible/.test(await page.textContent('#ol-ac .src-badge')));
  await page.evaluate(() => olPick(0)); await page.waitForTimeout(200);
  check('…and fills an audiobook copy and the Audible link (as a pill — it used to look for the old text box)',
    (await page.evaluate(() => bookCopiesForSave())).some(c => c.format === 'audio' && c.narrator === 'Jeff Hays') &&
    J(await page.evaluate(() => _linkPills.f)) === J(['https://www.audible.com/pd/B08J3SRN3X']));
  await page.evaluate(() => closeModal());

  // ── 5. A link from Audible itself, as before ───────────────────────
  await page.click('#addBtn'); await page.waitForSelector('#modal.open');
  calls.ol.length = 0;
  await lookup('https://www.audible.com/pd/Dungeon-Crawler-Carl-Audiobook/B08J3SRN3X');
  check('an Audible link goes to Audible alone', calls.ol.length === 0 && /Dungeon Crawler Carl/.test(await page.textContent('#ol-ac')));
  await page.evaluate(() => olPick(0)); await page.waitForTimeout(200);
  check('…and a second Audible link is not added when one is there', await page.evaluate(() => _linkPills.f.length) === 1);
  await page.evaluate(() => closeModal());

  // ── 6. A short link says why it cannot be read ─────────────────────
  calls.ol.length = 0; calls.aud.length = 0;
  await page.click('#addBtn'); await page.waitForSelector('#modal.open');
  await lookup('https://a.co/d/0Abc123');
  check('a short a.co link explains itself and asks nobody', /short Amazon link/.test(await page.textContent('#olHint')) && calls.ol.length === 0 && calls.aud.length === 0, await page.textContent('#olHint'));
  await page.evaluate(() => closeModal());

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
