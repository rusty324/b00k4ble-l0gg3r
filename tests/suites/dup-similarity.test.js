// Find duplicates scores near-misses (core.js dupScore): typos, a subtitle on
// one side, initials written differently. Each row shows its score and why;
// the filter at the top sets the lowest score listed, and is remembered.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const bk = (n, title, author, extra = {}) => ({ id: 1700000000000 + n, title, author, status: 'want', formats: ['ebook'], ...extra });
const BOOKS = [
  bk(1, "Harry Potter and the Sorcerer's Stone", 'J.K. Rowling'),
  bk(2, 'Harry Potter and the Sorcerers Stone', 'J. K. Rowling'),        // exact once punctuation goes
  bk(3, 'Harry Poter and the Sorcerer Stone', 'Rowling'),                 // typos, shorter author
  bk(4, 'The Hobbit', 'J.R.R. Tolkien'),
  bk(5, 'The Hobit', 'J. Tolkien'),                                       // typo + initials
  bk(6, 'Dune', 'Frank Herbert'),
  bk(7, 'Dune: Deluxe Edition', 'Frank Herbert'),                         // subtitle
  bk(8, 'Collected Stories', 'Saul Bellow'),
  bk(9, 'Collected Stories', 'Gabriel García Márquez'),                   // other author: never listed
  bk(10, 'Emma', 'Jane Austen'), bk(11, 'Gemma', 'Someone Else'),
];
const MEDIA = [
  { id: 1700000000101, title: 'Dune', type: 'movie', year: '1984', copies: [{ format: 'dvd' }] },
  { id: 1700000000102, title: 'Dune', type: 'movie', year: '2021', copies: [{ format: 'bluray' }] },
  { id: 1700000000103, title: 'The Godfather', type: 'movie', copies: [{ format: 'dvd' }] },
  { id: 1700000000104, title: 'The Godfater', type: 'movie', copies: [{ format: 'dvd' }] },
];

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route(/openlibrary\.org/, r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(([b, m]) => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify(b)); localStorage.setItem('mediaLibrary', JSON.stringify(m));
    localStorage.setItem('videoGames', '[]'); localStorage.setItem('bookWishlist', '[]');
    localStorage.setItem('activeTab', 'books'); localStorage.setItem('viewMode', 'card');
  }, [BOOKS, MEDIA]);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(800);

  const sc = await page.evaluate(() => {
    const b = n => books.find(x => x.id === 1700000000000 + n), m = n => mediaLibrary.find(x => x.id === 1700000000100 + n);
    const s = (k, x, y) => dupScore(k, x, y);
    return { hp: s('books', b(1), b(2)), typo: s('books', b(1), b(3)), hob: s('books', b(4), b(5)), sub: s('books', b(6), b(7)),
      other: s('books', b(8), b(9)), emma: s('books', b(10), b(11)), remake: s('media', m(1), m(2)), god: s('media', m(3), m(4)),
      sym: s('books', b(3), b(1)).score === s('books', b(1), b(3)).score };
  });
  // The scanner scripts' own titleSimilarity (a number, used to rank TMDb, Open
  // Library and Identify results) must not be shadowed by anything in core.js:
  // a same-named function there once turned every ranking score into NaN.
  const sim = await page.evaluate(() => [titleSimilarity('Dune', 'Dune'), titleSimilarity('Dune', 'Dune Messiah'), titleSimilarity('', 'x')]);
  check('titleSimilarity is still the scanner\'s number (1 for equal titles, lower for different, 0 for blank)',
    sim.every(x => typeof x === 'number') && sim[0] === 1 && sim[1] > 0 && sim[1] < 1 && sim[2] === 0, J(sim));
  check('an exact match scores 100', sc.hp.score === 100, J(sc.hp));
  check('typos and a shorter author score high but below 100', sc.typo.score >= 80 && sc.typo.score < 100 && sc.typo.why.includes('title spelled differently'), J(sc.typo));
  check('"The Hobit" by "J. Tolkien" is a near-miss of The Hobbit', sc.hob.score >= 80 && sc.hob.score < 100, J(sc.hob));
  check('a subtitle on one side is a near-miss', sc.sub.score >= 85 && sc.sub.why.includes('subtitle differs'), J(sc.sub));
  check('same title, other author stays below the floor', sc.other.score <= 60, J(sc.other));
  check('unrelated short titles score low', sc.emma.score < 70, J(sc.emma));
  check('a remake (other year) scores 60', sc.remake.score === 60 && sc.remake.why.includes('years differ'), J(sc.remake));
  check('a misspelled film is a near-miss', sc.god.score >= 85 && sc.god.score < 100, J(sc.god));
  check('the score is symmetric', sc.sym);

  const groups = min => page.evaluate(([k, m]) => duplicateGroups(k, m).map(g => g.map(r => r.id % 100)), ['books', min]);
  check('exact only (100) finds the one exact group', J(await groups(100)) === J([[1, 2]]), J(await groups(100)));
  check('at 80 the near-misses join', J(await groups(80)) === J([[6, 7], [1, 2, 3], [4, 5]]), J(await groups(80)));

  await page.evaluate(() => openDuplicates()); await page.waitForTimeout(150);
  check('the sheet opens at 80 by default', await page.inputValue('#dupMinScore') === '80');
  const pcts = await page.locator('#dupesBody .dup-pct').allTextContents();
  check('every row shows a score', pcts.length === (await page.locator('#dupesBody .dup-row').count()) && pcts.every(p => /^\d+%$/.test(p)), J(pcts));
  check('the reason is shown', /subtitle differs/.test(await page.locator('#dupesBody').textContent()));
  await page.selectOption('#dupMinScore', '100'); await page.waitForTimeout(150);
  check('raising the filter to 100 leaves only exact groups', (await page.locator('#dupesBody .dup-group').count()) === 1);
  await page.selectOption('#dupMinScore', '60'); await page.waitForTimeout(150);
  check('lowering it to 60 shows the remake too', /years differ/.test(await page.locator('#dupesBody').textContent()));
  await page.reload(); await page.waitForTimeout(700);
  await page.evaluate(() => openDuplicates()); await page.waitForTimeout(150);
  check('the setting is remembered', await page.inputValue('#dupMinScore') === '60');

  const t = await page.evaluate(() => {
    const many = Array.from({ length: 3000 }, (_, i) => ({ id: i + 1, title: `Book number ${i} of ${['red', 'blue', 'green'][i % 3]} things`, author: `Author ${i % 400}` }));
    const save = books; books = many.map(normalizeBook); const t0 = performance.now(); duplicateGroups('books', 60); const dt = performance.now() - t0; books = save; return dt;
  });
  check('3,000 books are scored in under 3 seconds', t < 3000, `${Math.round(t)}ms`);

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
