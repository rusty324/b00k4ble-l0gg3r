// Look up a book from a shared Kindle link (js/scanner/book-search.js): the
// ASIN is read from the query string Kindle's Share uses (and from store-page
// paths, and out of a sentence around the link); Open Library is asked for
// it; a hit fills the form with an e-book copy and a Kindle link; a miss still
// files the ASIN and link; short a.co links say why they cannot be read. An
// Audible hit fills an audiobook copy but no Audible link: finding a book
// there is no sign of owning it there. Both services are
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
  let olByTitle = [];   // what a title search (not an id_amazon one) returns
  let audHit = true;
  const cors = { 'access-control-allow-origin': '*', 'content-type': 'application/json' };
  await ctx.route(/openlibrary\.org\/search\.json/, r => { calls.ol.push(decodeURIComponent(r.request().url())); const u = decodeURIComponent(r.request().url()); r.fulfill({ status: 200, headers: cors, body: J({ docs: /id_amazon/.test(u) ? olDocs : olByTitle }) }); });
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

  // ── 2b. The Kindle app's own share text ────────────────────────────
  const SHARE = 'I think you might like this book: How to Defeat a Demon King in Ten Easy Steps (Error: Hero Not Found Book 1) by Andrew Rowe https://www.amazon.com/dp/B0F2JFR6JF?ref_=quick_view_ref_tag';
  const parsed = await page.evaluate(SHARE => ({
    real: parseShareText(SHARE),
    by: parseShareText('I think you might like this book: Led by Fire (Wild, Book 2) by Jo Smith https://www.amazon.com/dp/B0ABCDEFGH'),
    plain: parseShareText('I think you might like this book: Dune by Frank Herbert https://www.amazon.com/dp/B000ABCDEF'),
    two: parseShareText('Check out: Good Omens by Terry Pratchett and Neil Gaiman https://www.amazon.com/dp/B000ABCDEF'),
    paren: parseShareText('I think you might like this book: Dune (Unabridged) by Frank Herbert https://www.amazon.com/dp/B000ABCDEF'),
    bare: parseShareText('https://www.amazon.com/dp/B08GB58KD5'),
  }), SHARE);
  check('the real Kindle share text gives title, series with its number, and author',
    J(parsed.real) === J({ title: 'How to Defeat a Demon King in Ten Easy Steps', author: 'Andrew Rowe', series: 'Error: Hero Not Found #1' }), J(parsed.real));
  check('a title with "by" in it, and a "Name, Book N" series', J(parsed.by) === J({ title: 'Led by Fire', author: 'Jo Smith', series: 'Wild #2' }), J(parsed.by));
  check('no series is fine; a parenthesis that is not a series stays in the title; two authors are joined',
    parsed.plain.series === '' && parsed.paren.title === 'Dune (Unabridged)' && parsed.two.author === 'Terry Pratchett, Neil Gaiman', J([parsed.plain, parsed.paren, parsed.two]));
  check('a bare link has no share text', parsed.bare === null);

  olDocs = []; olByTitle = [{ key: '/works/OL2W', title: 'How to Defeat a Demon King in Ten Easy Steps', author_name: ['Andrew Rowe'], first_publish_year: 2025, cover_i: 12345 }];
  calls.ol.length = 0; calls.aud.length = 0;
  await page.click('#addBtn'); await page.waitForSelector('#modal.open');
  await lookup(SHARE);
  check('the share text is the result: title, author, series — with no Audible request', /How to Defeat a Demon King/.test(await page.textContent('#ol-ac')) &&
    /Andrew Rowe/.test(await page.textContent('#ol-ac')) && /Error: Hero Not Found #1/.test(await page.textContent('#ol-ac')) && calls.aud.length === 0, await page.textContent('#ol-ac'));
  await page.evaluate(() => olPick(0)); await page.waitForTimeout(300);
  const sh = await page.evaluate(() => ({ t: document.getElementById('f-title').value, a: document.getElementById('f-author').value,
    s: document.getElementById('f-series').value, n: document.getElementById('f-seriesIndex').value, cover: document.getElementById('f-coverUrl').value,
    copies: bookCopiesForSave(), links: [..._linkPills.f] }));
  check('picking it fills the form from the text', sh.t === 'How to Defeat a Demon King in Ten Easy Steps' && sh.a === 'Andrew Rowe' && sh.s === 'Error: Hero Not Found' && sh.n === '1', J(sh));
  check('…the ASIN lands on an e-book copy, with the Kindle link', sh.copies.some(c => c.format === 'ebook' && c.asin === 'B0F2JFR6JF') && J(sh.links) === J(['https://read.amazon.com/?asin=B0F2JFR6JF']), J(sh));
  check('…and the cover comes from a title match when there is one', /12345/.test(sh.cover), sh.cover);
  check('…saying it came from the share', /your Kindle share/.test(await page.textContent('#olHint')));
  await page.evaluate(() => closeModal());
  olByTitle = [{ key: '/works/OL9W', title: 'A Completely Different Book', author_name: ['Someone Else'], cover_i: 999 }];
  await page.click('#addBtn'); await page.waitForSelector('#modal.open');
  await lookup(SHARE); await page.evaluate(() => olPick(0)); await page.waitForTimeout(300);
  check('a title match that is a different book is ignored: no cover, but the text still fills the form',
    await page.inputValue('#f-coverUrl') === '' && await page.inputValue('#f-title') === 'How to Defeat a Demon King in Ten Easy Steps');
  await page.evaluate(() => closeModal());
  olByTitle = [];

  // ── 2c. The share text arrives on two lines ────────────────────────
  // (the sentence, then the link) — and a one-line box must not lose the join.
  olDocs = []; olByTitle = [];
  await page.click('#addBtn'); await page.waitForSelector('#modal.open');
  const two = await page.evaluate(() => {
    const el = document.getElementById('f-ol'); el.focus();
    const text = 'I think you might like this book: How to Defeat a Demon King in Ten Easy Steps (Error: Hero Not Found Book 1) by Andrew Rowe\r\nhttps://www.amazon.com/dp/B0F2JFR6JF?ref_=quick_view_ref_tag\n';
    // A real paste event on the field (so the page's own onpaste wiring runs), with the clipboard text attached.
    const ev = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'clipboardData', { value: { getData: () => text } });
    el.dispatchEvent(ev);
    return { prevented: ev.defaultPrevented, value: el.value };
  });
  check('a two-line paste is joined with a space (not glued), and the default paste is stopped',
    two.prevented && /Andrew Rowe https:\/\/www\.amazon\.com\/dp\/B0F2JFR6JF/.test(two.value) && !/[\r\n]/.test(two.value), J(two));
  await page.waitForTimeout(900);
  check('…and the lookup runs on it: the book appears', /How to Defeat a Demon King/.test(await page.textContent('#ol-ac')) && /Andrew Rowe/.test(await page.textContent('#ol-ac')), await page.textContent('#ol-ac'));
  const one = await page.evaluate(() => { let prevented = false; olPaste({ clipboardData: { getData: () => 'Dune Herbert' }, preventDefault() { prevented = true; }, target: document.getElementById('f-ol') }); return prevented; });
  check('a one-line paste is left to the browser', one === false);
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
  const c4 = await page.evaluate(() => bookCopiesForSave());
  check('…and fills an audiobook copy, in place of the untouched print copy a new form starts with',
    J(c4.map(c => c.format)) === J(['audio']) && c4[0].narrator === 'Jeff Hays' && c4[0].asin === 'B08J3SRN3X', J(c4));
  check('…but adds no Audible link: found there is not owned there', J(await page.evaluate(() => _linkPills.f || [])) === '[]');
  await page.evaluate(() => closeModal());

  // ── 5. A link from Audible itself, as before ───────────────────────
  await page.click('#addBtn'); await page.waitForSelector('#modal.open');
  calls.ol.length = 0;
  await lookup('https://www.audible.com/pd/Dungeon-Crawler-Carl-Audiobook/B08J3SRN3X');
  check('an Audible link goes to Audible alone', calls.ol.length === 0 && /Dungeon Crawler Carl/.test(await page.textContent('#ol-ac')));
  await page.evaluate(() => olPick(0)); await page.waitForTimeout(200);
  check('…and adds no Audible link either', (await page.evaluate(() => (_linkPills.f || []).length)) === 0);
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
