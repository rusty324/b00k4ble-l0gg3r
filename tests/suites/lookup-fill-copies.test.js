// Where a lookup's identifiers land in the book form (book-copies.js
// fillBookCopy). An Open Library ISBN goes on an e-book copy, not a print
// one; an Audible hit on an audiobook copy. A copy of that format takes them
// while it has a blank they would fill and no different ISBN or ASIN; when
// every one is full (another edition), the lookup gets a copy of its own. The
// untouched print copy a new form starts with gives way to a lookup's copy.
// A barcode scan still fills the print copy.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext();
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    for (const k of ['myLibrary', 'mediaLibrary', 'videoGames', 'bookWishlist']) localStorage.setItem(k, '[]');
    localStorage.setItem('activeTab', 'books');
  });
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(600);

  // Opens a fresh Add form (or one holding these copies), runs the fills, returns the copies.
  const run = (start, fills) => page.evaluate(([start, fills]) => {
    openAddModal();
    if (start) setBookCopies(start.map((c, i) => ({ id: 'c' + i, ...c })));
    fills.forEach(f => fillBookCopy(f));
    const out = bookCopiesForSave().map(c => [c.format, c.isbn || '', c.asin || '', c.narrator || ''].join('|'));
    closeModal();
    return out;
  }, [start, fills]);
  const OL = { isbn: '9780063060074' };
  const AUD = { format: 'audio', asin: 'B08XQ3LZKD', narrator: 'Victor Bevine' };

  let c = await run(null, [OL]);
  check('an Open Library ISBN on a new form becomes an e-book copy, not the print one', J(c) === J(['ebook|9780063060074||']), J(c));
  c = await run(null, [AUD]);
  check('an Audible hit on a new form becomes an audiobook copy', J(c) === J(['audio||B08XQ3LZKD|Victor Bevine']), J(c));
  c = await run(null, [{ format: 'physical', isbn: '9780063029903' }]);
  check('a barcode scan still fills the print copy', J(c) === J(['physical|9780063029903||']), J(c));
  c = await run([{ format: 'physical' }], [OL]);
  check('a print copy chosen by hand stays, and the ISBN goes on a new e-book copy', J(c) === J(['physical|||', 'ebook|9780063060074||']), J(c));

  c = await run([{ format: 'ebook', asin: 'B08XQ1NNX7' }], [OL]);
  check('an e-book copy with a blank ISBN takes it', J(c) === J(['ebook|9780063060074|B08XQ1NNX7|']), J(c));
  c = await run([{ format: 'ebook', isbn: '9780000000002', asin: 'B08XQ1NNX7' }], [OL]);
  check('a full e-book copy (another ISBN) is left alone; the lookup gets its own copy', J(c) === J(['ebook|9780000000002|B08XQ1NNX7|', 'ebook|9780063060074||']), J(c));
  c = await run([{ format: 'ebook', isbn: '9780063060074' }], [OL]);
  check('the same ISBN twice adds nothing', J(c) === J(['ebook|9780063060074||']), J(c));

  c = await run([{ format: 'audio', asin: 'B08XQ3LZKD' }], [AUD]);
  check('an audiobook copy missing its narrator is filled in', J(c) === J(['audio||B08XQ3LZKD|Victor Bevine']), J(c));
  c = await run([{ format: 'audio', asin: 'B000000001', narrator: 'Someone Else' }], [AUD]);
  check('a full audiobook copy (another ASIN) is left alone; the lookup gets its own copy', J(c) === J(['audio||B000000001|Someone Else', 'audio||B08XQ3LZKD|Victor Bevine']), J(c));
  c = await run([{ format: 'audio', narrator: 'Typed By Hand' }], [AUD]);
  check('a narrator typed by hand is not overwritten', J(c) === J(['audio||B08XQ3LZKD|Typed By Hand']), J(c));

  check('no page errors', errors.length === 0, errors.join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
