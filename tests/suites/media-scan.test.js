// scan_media.py: walks a media server's audiobooks, ebooks, movies and shows
// folders, compares them with the app's exports, and writes what is new as
// import files plus a report — without touching the media folders. Part 1
// checks what it found (tests/py/media_scan.py builds the folders); part 2
// imports its two files into the app, as you would.
const { launch, BASE, REPO, reporter } = require('../lib');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { check, finish, crash } = reporter();
const J = JSON.stringify;

(async () => {
  // ── 1. The scan ───────────────────────────────────────────────────
  const py = spawnSync('python3', ['-B', path.join(REPO, 'tests/py/media_scan.py')], { encoding: 'utf8' });
  let r;
  try { r = JSON.parse(py.stdout); } catch { check('the scan ran', false, (py.stdout + py.stderr).slice(0, 600)); process.exit(finish() ? 1 : 0); }
  check('the scan succeeds', r.status === 0, r.stderr.slice(-400));
  check('nothing under the media folder is created, changed or removed', r.unchanged === true);
  check('the export it read is left as it was', r.books_export_unchanged === true);

  const NB = Object.fromEntries(r['new-books.json'].items.map(b => [b.title, b]));
  const NM = Object.fromEntries(r['new-media.json'].items.map(m => [m.title, m]));
  const R = r['report.json'];
  check('new books are only those the app lacks',
    J(Object.keys(NB).sort()) === J(['Artemis', 'Dune Messiah', 'Ex-Heroes', 'One-Punch Man, Vol. 1', 'One-Punch Man, Vol. 2', 'Project Hail Mary', 'The Martian', 'The Way of Kings', 'Turn Right at Machu Picchu']),
    J(Object.keys(NB)));
  check('an OpenAudible file straight in an author folder is cleaned like a folder name, keeping its ASIN, and is not renamed to the author',
    NB['Turn Right at Machu Picchu'] && NB['Turn Right at Machu Picchu'].author === 'Mark Adams' &&
    NB['Turn Right at Machu Picchu'].copies[0].asin === 'B004XYZ123' && !NB['Mark Adams'], J(NB['Turn Right at Machu Picchu']));
  check("a book whose title is only its author's name is not offered as new, and is flagged",
    !NB['Thomas Cleary'] && r['report.json'].needsALook.some(x => x.title === 'Thomas Cleary' && /only the author's name/.test(x.why)), J(r['report.json'].needsALook));
  check('the report lists every title the scan found, for the app to search',
    r['report.json'].scannedBooks.length >= r['report.json'].counts.booksOnServer && r['report.json'].scannedBooks.some(b => b.title === 'Dune' && b.author === 'Frank Herbert') &&
    r['report.json'].scannedMedia.length === r['report.json'].counts.filmsAndShowsOnServer, J(r['report.json'].counts));
  check('a Calibre book keeps its series number, year and ISBN, as an ebook copy',
    NB['The Way of Kings'].series === 'The Stormlight Archive #1' && NB['The Way of Kings'].year === '2010' &&
    J(NB['The Way of Kings'].copies) === J([{ format: 'ebook', isbn: '9780765326355', asin: 'B003P2WO5E' }]), J(NB['The Way of Kings']));
  check('a mobi and an epub with one name are one book with one ebook copy',
    J(NB['Ex-Heroes'].copies) === J([{ format: 'ebook' }]) && NB['Ex-Heroes'].author === 'Peter Clines', J(NB['Ex-Heroes']));
  check('an epub with a meaningless file name is read by its own metadata', NB['The Martian'] && NB['The Martian'].author === 'Andy Weir');
  check("a loose epub's ISBN comes from its own metadata", J(NB['The Martian'].copies) === J([{ format: 'ebook', isbn: '9780553418026' }]), J(NB['The Martian']));
  check("an audiobook's ISBN, ASIN and narrator come from Audiobookshelf's metadata.json beside it, on the audio copy only",
    J(NB['Project Hail Mary'].copies) === J([{ format: 'ebook' }, { format: 'audio', isbn: '9780593135228', asin: 'B08G9PRS1K', narrator: 'Ray Porter' }]), J(NB['Project Hail Mary']));
  check("…or from Audiobookshelf's metadata folder, matched by title and author",
    J(NB.Artemis.copies) === J([{ format: 'audio', isbn: '9781524779520', asin: 'B0728ZY6X4', narrator: 'Rosario Dawson' }]), J(NB.Artemis));
  check('an OpenAudible folder ("Title ASIN LC 64 22050 Stereo") matches the app by its ASIN, also an ISBN-10 one',
    !Object.keys(NB).some(t => /Desert|We Few|Stereo/.test(t)), J(Object.keys(NB)));
  check('"Bob Brier, The Great Courses" is two authors, so "The Great Courses" matches', !NB['The History of Ancient Egypt']);
  check('"The Darkness Compendium, Volume 2" is "Darkness Compendium Vol. 2"', !NB['The Darkness Compendium, Volume 2']);
  const MB = Object.fromEntries(R.maybeAlreadyInApp.map(m => [m.record.title, m.inApp.id]));
  check('close titles by the same author are kept out of new-books.json, each beside the book it resembles',
    J(MB) === J({ 'Star Wars From a Certain Point of View': 114, 'The Annotated Sword of Shannara: 35th Anniversary Edition': 115 }), J(MB));
  check('…and written to maybe-books.json to import if they are new after all',
    J(r['maybe-books.json'].items.map(b => b.title).sort()) === J(Object.keys(MB).sort()));
  check('"Series: Title" is the app\'s bare title by the same author ("Thrawn Ascendancy I: Chaos Rising" is "Chaos Rising")',
    !NB['Thrawn Ascendancy I: Chaos Rising'] && !('Thrawn Ascendancy I: Chaos Rising' in MB));
  const A2 = r.answered;
  check('with matches.json: a title marked the same is matched, one marked different is new, and neither is a maybe',
    A2.status === 0 && J(A2.maybe) === J([]) && A2.new.includes('The Annotated Sword of Shannara: 35th Anniversary Edition') &&
    !A2.new.includes('Star Wars From a Certain Point of View'), J(A2));
  check('…an answer naming a book the app lacks is flagged, and the book stays new; the file is left in place',
    A2.review.some(w => /Nonexistent Book/.test(w)) && A2.new.includes('Dune Messiah') && A2.matches_kept === true, J(A2.review));
  check('…and a film answered in "sameMedia" is matched to the app record it names: no longer new, no longer missing',
    !A2.new_media.includes(A2.media_answered) && A2.media_missing_before.includes(A2.media_answered_id) &&
    !A2.media_missing_ids.includes(A2.media_answered_id), J(A2));
  check('"Dune Messiah" is not "Dune": a new book', !!NB['Dune Messiah'] && !('Dune Messiah' in MB));
  check('Vol. 1 and Vol. 2 stay two books', NB['One-Punch Man, Vol. 1'].series === 'One-Punch Man #1' && NB['One-Punch Man, Vol. 2'].series === 'One-Punch Man #2');
  check('an audiobook in CD1 / CD2 folders with an epub beside it is one book, both copies',
    J(NB['Project Hail Mary'].copies.map(c => c.format)) === J(['ebook', 'audio']), J(NB['Project Hail Mary']));
  check('a single-file audiobook in its author folder is a book', NB.Artemis && NB.Artemis.author === 'Andy Weir' && NB.Artemis.copies[0].format === 'audio');
  check('a book in the app matched by its ASIN is not new, though its title is spelt otherwise', !NB['Words of Radiance']);
  check('new records are wanted, unrated, with unique ids above every existing one',
    r['new-books.json'].items.concat(r['new-media.json'].items).every(x => x.status === 'want' && x.id > 203) &&
    new Set(r['new-books.json'].items.concat(r['new-media.json'].items).map(x => x.id)).size === 12);

  check('new films and shows: a release-name file, a title with a year in it, a show and its seasons',
    J(Object.keys(NM).sort()) === J(['Alien', 'Blade Runner 2049', 'Severance']) && NM.Alien.year === '1979' &&
    NM['Blade Runner 2049'].year === '2017' && J(NM.Severance.copies) === J([{ format: 'digital', seasons: [1] }]), J(NM));
  check('a film matched by TMDb id, one by title and year (Disc 1 / Disc 2 is one film), and a show by title, are not new',
    !NM['The Matrix'] && !NM.Heat && !NM.HEAT && !NM['The Expanse']);
  check('extras and samples are not films', !Object.keys(NM).some(t => /making|sample/i.test(t)));

  check('a copy to add: Dune is in the app as audio and print, the server has the ebook (author as "Herbert, Frank")',
    J(R.bookCopiesToAdd.map(b => [b.id, b.add, b.ids])) === J([[100, ['ebook'], { ebook: { isbn: '9780441013593' } }]]), J(R.bookCopiesToAdd));
  check("ISBN / ASIN to add: Dune's audio copy in the app has neither; Neuromancer's ebook lacks its ISBN; Words of Radiance has its ASIN",
    J(R.identifiersToAdd.map(x => [x.id, x.format, x.isbn || '', x.asin || ''])) ===
    J([[100, 'audio', '9781427201430', 'B002V1OF70'], [102, 'ebook', '0441569595', '']]), J(R.identifiersToAdd));
  check('seasons to add: the app records season 1, the server has 1–3 (specials ignored)',
    J(R.seasonsToAdd.map(m => [m.id, m.addSeasons])) === J([[201, [2, 3]]]), J(R.seasonsToAdd));
  check('not on the server: an ebook record, and a film — but not a print-only book',
    J(R.booksNotOnServer.map(b => b.id)) === J([103]) && J(R.mediaNotOnServer.map(m => m.id)) === J([203]), J([R.booksNotOnServer, R.mediaNotOnServer]));
  check('films and shows held only on Blu-ray, DVD (also a legacy formats list) or streaming are not looked for on the server',
    !R.mediaNotOnServer.some(m => [204, 205, 206].includes(m.id)), J(R.mediaNotOnServer));
  check('the same book in two Calibre entries is a duplicate on disk',
    R.duplicatesOnDisk.length === 1 && R.duplicatesOnDisk[0].title === 'Dune' && R.duplicatesOnDisk[0].format === 'ebook' && R.duplicatesOnDisk[0].in.length === 2, J(R.duplicatesOnDisk));
  check('a Calibre entry with no files is reported, not imported', R.problems.some(p => /Empty Entry/.test(p)) && !NB['Empty Entry']);
  check('a guessed author is flagged for a look', R.needsALook.some(x => x.title === 'Ex-Heroes'), J(R.needsALook));
  check('the readable report says the same', /New books, to import from new-books\.json \(9\)/.test(r.report_txt) && /The Expanse: seasons 2–3/.test(r.report_txt));
  check('it will not write inside a media folder', r.inside_status !== 0 && r.inside_written === false);
  check('with no exports, every book found is new; skipped folders give no films',
    r.bare_status === 0 && r.bare_books.length === 19 && r.bare_media.length === 0, J(r.bare_books && r.bare_books.map(b => b.title)));

  check('--data reads books.json and media.json from a data repo folder, with the same result',
    r.data_status === 0 && r.data_same === true, `status ${r.data_status}`);
  check('--data on a folder without them fails', r.data_missing_status !== 0);

  const N = r.nightly;
  check('the nightly script runs three nights without error', J(N.status) === J([0, 0, 0]), N.err);
  check('…commits the results into mediaLibrarySaveData/scan/ on main, beside the app\'s files',
    J(N.tree) === J(['mediaLibrarySaveData/books.json', 'mediaLibrarySaveData/media.json',
      'mediaLibrarySaveData/scan/links.json', 'mediaLibrarySaveData/scan/matches.json', 'mediaLibrarySaveData/scan/maybe-books.json', 'mediaLibrarySaveData/scan/new-books.json',
      'mediaLibrarySaveData/scan/new-media.json', 'mediaLibrarySaveData/scan/report.json', 'mediaLibrarySaveData/scan/report.txt',
      'mediaLibrarySaveData/wishlist.json']), J(N.tree));
  check('…bringing matches.json over from the old scan-reports branch, and using it',
    /Brought matches\.json over/.test(N.out1) && N.answer_used === true, N.out1);
  check('…makes no commit when nothing changed, and one when the library did',
    J(N.commits) === J([1, 1, 2]) && /No change/.test(N.second), J(N.commits) + ' ' + N.second);
  check('…reads the library at its newest (a book added in the app is no longer offered)', N.artemis_gone === true);
  check('…when the app pushes during a scan, replays its commit on top and pushes again, losing nothing of the app\'s',
    N.raced === true && N.app_files_kept === true, J(N));
  check('…and its commits touch nothing outside scan/', N.scan_touched_only_scan === true);

  // ── Titles, formats and server ids (a second, smaller server) ─────
  const M = r.match, miss = x => Object.fromEntries((x.booksNotOnServer || []).map(b => [b.id, b]));
  const m1 = miss(M);
  check('missing: only what is, each by format', J(Object.entries(m1).map(([id, b]) => [+id, b.missing])) ===
    J([[3, ['ebook']], [4, ['ebook']], [5, ['audio']], [11, ['ebook']], [12, ['audio', 'ebook']]]), J(M.err || Object.values(m1)));
  check('"Halo: First Strike" and "Halo: Ghosts of Onyx" are two books, not one twice', M.duplicatesOnDisk.length === 0, J(M.duplicatesOnDisk));
  check('"Thrawn: Treason" is not "Thrawn", nor maybe', !M.maybeAlreadyInApp.length && M.newBooks.some(b => b.title === 'Thrawn: Treason'), J(M.maybeAlreadyInApp));
  check('a book found in one format says so', J(m1[5].found) === J({ ebook: ['Chaos Rising'] }), J(m1[5]));
  check('a near title by the author is suggested, by its server id',
    J(m1[11].suggest) === J([M.scannedBooks.find(b => /Longbourne/.test(b.title)).serverId]) && !m1[3].suggest, J([m1[11], m1[3]]));
  check("Audiobookshelf's database names an audiobook's folder: title, ASIN and item id",
    M.scannedBooks.some(b => b.serverId === 'abs:item-dune' && b.title === 'Dune' && b.inApp === 10) &&
    M.identifiersToAdd.some(x => x.id === 10 && x.asin === 'B002V1OF70'), J(M.scannedBooks));
  check("a Calibre entry's server id is its uuid", R.scannedBooks.some(b => b.serverId === 'calibre:uuid-1'));
  check('import files carry no server ids', !/serverIds/.test(M.imports) && M.newBooks.every(b => b.serverIds.length));
  check('a book renamed in the app is still found, by the match links.json kept',
    M.links['abs:item-dune'] === 10 && !miss(r.match_renamed)[10], J(r.match_renamed.booksNotOnServer));
  const m3 = miss(r.match_answered);
  check('answers by server id and "notOnServer" settle those formats for good', !m3[3] && !m3[12] && !!m3[4], J(m3));
  check('a number that differs is listed with both; the same ISBN as 10 and 13 digits is not a difference',
    J(M.identifiersDiffer) === J([{ id: 14, title: 'Other Isbn', author: 'Ida Num', format: 'ebook', kind: 'isbn', app: '9780804429573', server: '9780441013593' }]), J(M.identifiersDiffer));
  check('…and not again once "keepIds" keeps yours', r.match_answered.identifiersDiffer.length === 0, J(r.match_answered.identifiersDiffer));
  check('an ISBN-10 compares as its ISBN-13', J(r.isbn) === J(['9780441569595', '9780804429573']), J(r.isbn));

  // ── 2. Importing the results into the app ─────────────────────────
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mscan-'));
  const booksFile = path.join(dir, 'new-books.json'), mediaFile = path.join(dir, 'new-media.json');
  fs.writeFileSync(booksFile, J(r['new-books.json'])); fs.writeFileSync(mediaFile, J(r['new-media.json']));

  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  await ctx.route('**/fonts.g**', x => x.abort()); await ctx.route('**/data/*.json', x => x.abort());
  await ctx.route('**/api.github.com/**', x => x.abort());
  const page = await ctx.newPage(); const errors = [], dialogs = [];
  page.on('pageerror', e => errors.push(e.message)); page.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
  await page.addInitScript(() => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    for (const k of ['myLibrary', 'mediaLibrary', 'videoGames', 'bookWishlist']) localStorage.setItem(k, '[]');
    localStorage.setItem('activeTab', 'books');
  });
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(600);
  await page.setInputFiles('#importFile', booksFile); await page.waitForTimeout(500);
  await page.evaluate(() => switchTab('media')); await page.waitForTimeout(200);
  await page.setInputFiles('#importFile', mediaFile); await page.waitForTimeout(500);
  const got = await page.evaluate(() => ({
    books: books.map(b => ({ t: b.title, f: formatsOf(b), s: b.series, isbn: (b.copies || []).map(c => c.isbn).filter(Boolean) })),
    media: mediaLibrary.map(m => ({ t: m.title, type: m.type, f: formatsOf(m), seasons: m.seasons || [] })),
  }));
  check('the app imports every new book', got.books.length === 9, J(dialogs));
  const wok = got.books.find(b => b.t === 'The Way of Kings') || {};
  check('…with its copies, series and ISBN as the scan wrote them',
    J(wok.f) === J(['ebook']) && wok.s === 'The Stormlight Archive #1' && J(wok.isbn) === J(['9780765326355']), J(wok));
  check('…and both copies of a book on the server twice over', J((got.books.find(b => b.t === 'Project Hail Mary') || {}).f) === J(['ebook', 'audio']));
  const sev = got.media.find(m => m.t === 'Severance') || {};
  check('the app imports every new film and show, a show with its seasons',
    got.media.length === 3 && sev.type === 'tv' && J(sev.f) === J(['digital']) && J(sev.seasons) === J([1]), J(got.media));
  check('no script errors', errors.length === 0, errors.join(' | '));
  await browser.close();

  process.exit(finish() ? 1 : 0);
})().catch(crash);
