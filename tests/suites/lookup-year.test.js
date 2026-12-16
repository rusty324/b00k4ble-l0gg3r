// A book lookup fills the form's "First published" year (js/scanner/scan-core.js
// yearFromDate / olFirstPublishYear, book-search.js fillYearFromLookup). Open
// Library's work-level first_publish_year comes first; an edition's messy
// publish_date, or an audiobook's release date, is only a fallback, and the
// earlier year wins when both are known. A year the user typed is never
// replaced; one the last lookup filled may be. A failed lookup leaves the
// field alone. Lookup copy rules still hold: Open Library to an e-book copy,
// Audible to an audiobook copy with no Audible link. Every service is faked.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext();
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route(/covers\.openlibrary/, r => r.abort());
  await ctx.route(/googleapis\.com/, r => r.abort());
  const cors = { 'access-control-allow-origin': '*', 'content-type': 'application/json' };

  // What each fake answers; tests change these between steps.
  const fake = {
    search: { byIsbn: {}, byTitle: [], titleDocs: [], fail: false },   // search.json
    books: {},                                                        // api/books by ISBN
    aud: null,                                                        // audnexus body
  };
  const calls = [];
  await ctx.route(/openlibrary\.org\/search\.json/, r => {
    const u = new URL(r.request().url()); calls.push(decodeURIComponent(u.search));
    if (fake.search.fail) return r.fulfill({ status: 503, headers: cors, body: '{}' });
    const q = u.searchParams.get('q') || '';
    const m = q.match(/^isbn:(\S+)/);
    const docs = m ? (fake.search.byIsbn[m[1]] || []) : fake.search.titleDocs;
    r.fulfill({ status: 200, headers: cors, body: J({ docs }) });
  });
  await ctx.route(/openlibrary\.org\/api\/books/, r => {
    const isbn = new URL(r.request().url()).searchParams.get('bibkeys').replace('ISBN:', '');
    const rec = fake.books[isbn];
    r.fulfill({ status: 200, headers: cors, body: J(rec ? { [`ISBN:${isbn}`]: rec } : {}) });
  });
  await ctx.route(/openlibrary\.org\/isbn\//, r => r.fulfill({ status: 404, headers: cors, body: '{}' }));
  await ctx.route(/openlibrary\.org\/works/, r => r.fulfill({ status: 200, headers: cors, body: J({ subjects: [] }) }));
  await ctx.route(/api\.audnex\.us/, r => fake.aud
    ? r.fulfill({ status: 200, headers: cors, body: J(fake.aud) })
    : r.fulfill({ status: 404, headers: cors, body: '{}' }));

  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    for (const k of ['myLibrary', 'mediaLibrary', 'videoGames', 'bookWishlist']) localStorage.setItem(k, '[]');
    localStorage.setItem('activeTab', 'books');
  });
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(600);

  // ── 1. Reading a year out of a catalogue's date ────────────────────
  const ys = await page.evaluate(() => [
    '2011', 'March 2011', 'Oct 5, 2010', '2010-10-05T00:00:00.000Z', 'c1999', '[1985?]', 1965,
    '', null, 'n.d.', '0999', '3011', '12345',
  ].map(yearFromDate));
  check('a year is read from messy dates; nothing from none, or an implausible year',
    J(ys) === J(['2011', '2011', '2010', '2010', '1999', '1985', '1965', '', '', '', '', '', '']), J(ys));
  check('the earlier year wins; blanks are ignored', await page.evaluate(() =>
    earliestYear('2011', '1965') === '1965' && earliestYear('', '2020') === '2020' && earliestYear(null, '') === ''));

  // Opens a fresh Add form (or Edit), runs a lookup and picks result i.
  const lookupAndPick = (q, i = 0, prep) => page.evaluate(async ([q, i, prep]) => {
    if (!document.getElementById('modal').classList.contains('open')) openAddModal();
    if (prep != null) document.getElementById('f-year').value = prep;
    _olResults = await olSearch(q);
    olPick(i);
    await new Promise(r => setTimeout(r, 300));   // the Audible follow-up
    return {
      year: document.getElementById('f-year').value,
      results: _olResults.map(r => r.year || ''),
      copies: bookCopiesForSave().map(c => [c.format, c.isbn || '', c.asin || ''].join('|')),
      links: [...(_linkPills.f || [])],
      hint: document.getElementById('ol-hint') ? document.getElementById('ol-hint').textContent : '',
    };
  }, [q, i, prep]);
  const close = () => page.evaluate(() => closeModal());

  // ── 2. A title search: the work's first-published year ─────────────
  fake.search.titleDocs = [
    { key: '/works/OL1W', title: 'Dune', author_name: ['Frank Herbert'], first_publish_year: 1965, isbn: ['9780441013593'] },
    { key: '/works/OL2W', title: 'Dune Messiah', author_name: ['Frank Herbert'], first_publish_year: 1969 },
  ];
  let r = await lookupAndPick('Dune');
  check('picking a title-search result fills First published from the work', r.year === '1965', J(r));
  check('…and its ISBN still goes on an e-book copy', J(r.copies) === J(['ebook|9780441013593|']), J(r.copies));
  r = await lookupAndPick('Dune', 1);
  check('a second pick replaces a year the first pick filled', r.year === '1969', r.year);
  await close();
  r = await lookupAndPick('Dune', 0, '1970');
  check('a year typed by hand is kept', r.year === '1970', r.year);
  await close();

  // Editing a saved book: its year is the user's, not a lookup's.
  await page.evaluate(() => {
    books.push(normalizeBook({ id: 'b1', title: 'Dune', author: 'Frank Herbert', year: '1966', copies: [{ id: 'c1', format: 'physical' }], status: 'want' }));
    openEditModal(books[books.length - 1].id);
  });
  r = await lookupAndPick('Dune');
  check('editing a book with a saved year: a lookup does not replace it', r.year === '1966', r.year);
  await close();

  // ── 3. An ISBN: work year first, edition date as fallback ──────────
  const ISBN = '9780441172719';
  fake.books[ISBN] = { title: 'Dune', authors: [{ name: 'Frank Herbert' }], publish_date: 'March 1990' };
  fake.search.byIsbn[ISBN] = [{ title: 'Dune', first_publish_year: 1965 }];
  r = await lookupAndPick(ISBN);
  check('an ISBN lookup fills the work\'s first-published year, not the edition\'s', r.year === '1965' && J(r.results) === J(['1965']), J(r));
  check('…and the ISBN goes on an e-book copy', J(r.copies) === J([`ebook|${ISBN}|`]), J(r.copies));
  await close();

  const ISBN2 = '9780000000019';
  fake.books[ISBN2] = { title: 'Some Book', authors: [{ name: 'A. Writer' }], publish_date: 'Oct 5, 2010' };
  fake.search.byIsbn[ISBN2] = [{ title: 'Some Book' }];   // Open Library knows no work year
  r = await lookupAndPick(ISBN2);
  check('no work year: the edition\'s messy date gives the year', r.year === '2010', J(r));
  await close();

  const ISBN3 = '9780000000026';
  fake.books[ISBN3] = { title: 'Undated', authors: [{ name: 'A. Writer' }], publish_date: 'n.d.' };
  fake.search.fail = true;
  r = await lookupAndPick(ISBN3);
  check('the year ask failing and no edition date: the field stays blank, the rest still fills',
    r.year === '' && await page.inputValue('#f-title') === 'Undated', J(r));
  await close();
  fake.search.fail = false;
  fake.search.byIsbn[ISBN3] = [{ title: 'Undated', first_publish_year: 2001 }];
  const again = await page.evaluate(async isbn => (await lookupISBN(isbn)).year, ISBN3);
  check('a cached hit whose year could not be asked asks again (the year alone) next time', again === '2001', again);

  // A hit cached before years were kept asks for the year alone.
  calls.length = 0;
  const ISBN4 = '9780000000033';
  fake.search.byIsbn[ISBN4] = [{ title: 'Old Cache', first_publish_year: 1954 }];
  const old = await page.evaluate(async isbn => {
    scanCacheSet(isbn, true, { title: 'Old Cache', subtitle: '', author: 'X', coverUrl: '', subjects: [], series: '', seriesHc: false, source: 'Open Library' });
    const a = await lookupISBN(isbn);
    return { year: a.year, cachedYear: scanCacheGet(isbn).year };
  }, ISBN4);
  check('an old cached hit gets its year from one search, and keeps it', old.year === '1954' && old.cachedYear === '1954' &&
    calls.length === 1 && calls[0].includes(`isbn:${ISBN4}`), J({ old, calls }));

  // ── 4. Audible: the release date, unless the book is older ─────────
  fake.aud = { title: 'The Hobbit', authors: [{ name: 'J.R.R. Tolkien' }], narrators: [{ name: 'Andy Serkis' }],
    releaseDate: '2020-09-24T00:00:00.000Z', asin: 'B0099SNGIK', genres: [] };
  fake.search.titleDocs = [{ title: 'The Hobbit', first_publish_year: 1937 }];
  calls.length = 0;
  r = await lookupAndPick('B0099SNGIK');
  check('the Audible result shows its release year', J(r.results) === J(['2020']), J(r.results));
  check('picking it fills the book\'s first-published year from Open Library, not the recording\'s',
    r.year === '1937' && calls.some(c => /title=The\+Hobbit/.test(c)), J({ r, calls }));
  check('…the ASIN is on an audiobook copy, and no Audible link is added',
    J(r.copies) === J(['audio||B0099SNGIK']) && r.links.length === 0, J(r));
  await close();

  fake.search.titleDocs = [{ title: 'The Hobbit and Other Stories', first_publish_year: 1937 }];
  r = await lookupAndPick('B0099SNGIK');
  check('Open Library\'s answer for another title is not used: the release year stays', r.year === '2020', r.year);
  await close();
  fake.search.fail = true;
  r = await lookupAndPick('B0099SNGIK');
  check('Open Library failing: the release year stays', r.year === '2020', r.year);
  await close();
  r = await lookupAndPick('B0099SNGIK', 0, '1999');
  check('Audible never replaces a typed year', r.year === '1999', r.year);
  await close();
  fake.search.fail = false;

  // ── 5. A barcode scan ──────────────────────────────────────────────
  const scan = await page.evaluate(() => {
    openPrefilledForm('9780441172719', { title: 'Dune', author: 'Frank Herbert', subjects: [], year: '1965' }, true);
    const formYear = document.getElementById('f-year').value;
    closeModal();
    quickAddScanned('9780000000040', { title: 'Quick', author: 'Q', subjects: [], year: '1980' }, true);
    return { formYear, saved: books.find(b => b.title === 'Quick').year };
  });
  check('a barcode scan fills First published in the form, and a quick add saves it', scan.formYear === '1965' && scan.saved === '1980', J(scan));

  check('no page errors', errors.length === 0, errors.join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
