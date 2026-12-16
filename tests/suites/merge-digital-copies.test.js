// Merging books folds an e-book (or audiobook) copy of one into the other's
// when they carry the same ISBN or ASIN and no different one, even though
// their other fields differ (edition wording, narrator, a note): it is the
// same edition, held once. Print copies, other formats and copies whose
// identifiers disagree stay separate. (merge.js sameDigitalCopy)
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
  });
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(600);

  const merge = (a, b) => page.evaluate(([a, b]) => mergeRecords('books', normalizeBook(a), [normalizeBook(b)]).copies
    .map(c => ({ format: c.format, isbn: c.isbn || '', asin: c.asin || '', narrator: c.narrator || '', edition: c.edition || '', note: c.note || '' })), [a, b]);
  const bk = (id, copies) => ({ id, title: 'Boundless', author: 'R.A. Salvatore', copies });

  let c = await merge(
    bk(1, [{ id: 'a1', format: 'audio', isbn: '9780063060081', asin: 'B08XQ3LZKD', narrator: 'Victor Bevine' }]),
    bk(2, [{ id: 'a2', format: 'audio', isbn: '978-0-06-306008-1', asin: 'b08xq3lzkd', edition: 'Unabridged', note: 'from Audible' }]));
  check('audiobook copies with the same ISBN and ASIN become one', c.length === 1, J(c));
  check('…keeping the first one\'s fields and filling its blanks from the other', c[0].narrator === 'Victor Bevine' && c[0].edition === 'Unabridged' && c[0].note === 'from Audible', J(c));

  c = await merge(
    bk(1, [{ id: 'e1', format: 'ebook', isbn: '9780063060074', asin: 'B08XQ1NNX7' }, { id: 'p1', format: 'physical', isbn: '9780063029903' }]),
    bk(2, [{ id: 'e2', format: 'ebook', isbn: '9780063060074', asin: 'B08XQ1NNX7', edition: 'Kindle' }, { id: 'a2', format: 'audio', asin: 'B08XQ3LZKD' }]));
  check('e-book copies with the same ISBN and ASIN become one; the other formats stay', J(c.map(x => x.format).sort()) === J(['audio', 'ebook', 'physical']) && c.find(x => x.format === 'ebook').edition === 'Kindle', J(c));

  c = await merge(bk(1, [{ id: 'e1', format: 'ebook', asin: 'B08XQ1NNX7' }]), bk(2, [{ id: 'e2', format: 'ebook', isbn: '9780063060074', asin: 'B08XQ1NNX7' }]));
  check('one copy lacking the ISBN still folds in on a matching ASIN, taking the ISBN', c.length === 1 && c[0].isbn === '9780063060074', J(c));

  c = await merge(bk(1, [{ id: 'e1', format: 'ebook', isbn: '9780063060074', asin: 'B08XQ1NNX7' }]), bk(2, [{ id: 'e2', format: 'ebook', isbn: '9780063060074', asin: 'B000000000' }]));
  check('a different ASIN keeps them apart, even with the same ISBN', c.length === 2, J(c));

  c = await merge(bk(1, [{ id: 'e1', format: 'ebook', isbn: '9780063060074' }]), bk(2, [{ id: 'a2', format: 'audio', isbn: '9780063060074' }]));
  check('an e-book and an audiobook never fold together', c.length === 2, J(c));

  c = await merge(bk(1, [{ id: 'p1', format: 'physical', isbn: '9780063029903', edition: 'Hardcover' }]), bk(2, [{ id: 'p2', format: 'physical', isbn: '9780063029903', edition: 'Signed' }]));
  check('print copies are left as they were (two on the shelf can share an ISBN)', c.length === 2, J(c));

  c = await merge(bk(1, [{ id: 'e1', format: 'ebook' }]), bk(2, [{ id: 'e2', format: 'ebook', edition: 'Kobo' }]));
  check('e-book copies with no identifiers are not guessed at', c.length === 2, J(c));

  check('no page errors', errors.length === 0, errors.join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
