// "Fill missing first-published years" (js/app/year-fill.js): a one-time pass
// over every book with no year, asking Open Library (faked here) by ISBN, else
// by exact title and author. Checks: typed years are never touched or asked
// about; work year first, edition date as a flagged fallback; conservative
// title matching (author must match; disagreeing years are listed to pick);
// 429s back off and retry; everything is written in ONE save and ONE sync
// push, and the bulk fill does not move books up "Recently updated" (a later
// real edit does); a year typed during the run wins; a closed tab resumes
// where it stopped; Stop writes what was found; an unanswering Open Library
// halts the run; Undo takes the fill back.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const cors = { 'access-control-allow-origin': '*', 'content-type': 'application/json' };
const T0 = 1700000000000;
const bk = (n, title, author, extra = {}) => ({ id: T0 + n, title, author, status: 'want', copies: [{ id: `c${n}`, format: 'physical' }], ...extra });
const withIsbn = (n, title, author, isbn, extra) => bk(n, title, author, { copies: [{ id: `c${n}`, format: 'ebook', isbn }], ...extra });

async function open(browser, lib, fake) {
  const ctx = await browser.newContext();
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route(/covers\.openlibrary|googleapis|audnex/, r => r.abort());
  await ctx.route(/openlibrary\.org\/search\.json/, async r => {
    const u = new URL(r.request().url());
    // The cards' own cover discovery (render-books.js) is not this tool's.
    if (u.searchParams.get('fields') === 'cover_i') return r.fulfill({ status: 200, headers: cors, body: '{"docs":[]}' });
    const q = u.searchParams.get('q') || '', title = u.searchParams.get('title') || '';
    const key = q ? q : `title:${title}`;
    fake.calls.push(key);
    const h = fake.hook && await fake.hook(key);
    if (h === 'hang') return;
    if (fake.fail || h === 'fail') return r.fulfill({ status: 503, headers: cors, body: '{}' });
    if ((fake.throttle[key] || 0) > 0) { fake.throttle[key]--; return r.fulfill({ status: 429, headers: cors, body: '{}' }); }
    const m = q.match(/^isbn:(\S+)/);
    const docs = m ? (fake.byIsbn[m[1]] || []) : (fake.byTitle[title] || []);
    r.fulfill({ status: 200, headers: cors, body: J({ docs }) });
  });
  await ctx.route(/openlibrary\.org\/isbn\//, r => {
    const isbn = r.request().url().match(/isbn\/([^.]+)\.json/)[1];
    fake.calls.push(`edition:${isbn}`);
    const ed = fake.editions[isbn];
    r.fulfill(ed ? { status: 200, headers: cors, body: J(ed) } : { status: 404, headers: cors, body: '{}' });
  });
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(lib => {
    window.YEAR_FILL_GAP_MS = 0; window.YEAR_FILL_BACKOFF_MS = 20;
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify(lib));
    for (const k of ['mediaLibrary', 'videoGames', 'bookWishlist']) localStorage.setItem(k, '[]');
    localStorage.setItem('activeTab', 'books');
  }, lib);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(600);
  await stubPush(page);
  return { ctx, page, errors };
}
// Count sync pushes (sync.js sets window.ghPush once it loads).
const stubPush = page => page.evaluate(() => { window.__pushes = []; window.ghPush = (c, recs) => window.__pushes.push([c, recs.length]); });
const newFake = () => ({ calls: [], byIsbn: {}, byTitle: {}, editions: {}, throttle: {}, fail: false, hook: null });
const years = page => page.evaluate(() => Object.fromEntries(books.map(b => [b.id - 1700000000000, b.year || ''])));
const runToEnd = page => page.waitForFunction(() => !(_yearFill && _yearFill.running), null, { timeout: 15000 });

(async () => {
  const browser = await launch();
  const allErrors = [];

  // ── 1. A whole run ─────────────────────────────────────────────────
  {
    const fake = newFake();
    fake.byIsbn['9780441013593'] = [{ title: 'Dune', first_publish_year: 1965 }];
    fake.byIsbn['9780000000019'] = [{ title: 'Some Book' }];               // no work year
    fake.editions['9780000000019'] = { publish_date: 'March 2003' };
    fake.byIsbn['9780000000026'] = [{ title: 'Typed' }];
    fake.byTitle['The Hobbit'] = [
      { title: 'The Hobbit', author_name: ['J. R. R. Tolkien'], first_publish_year: 1938 },
      { title: 'The Hobbit', author_name: ['J.R.R. Tolkien'], first_publish_year: 1937 },
      { title: 'The Hobbit Companion', author_name: ['David Day'], first_publish_year: 1990 },
    ];
    fake.byTitle['Emma'] = [
      { title: 'Emma', author_name: ['Jane Austen'], first_publish_year: 1815 },
      { title: 'Emma', author_name: ['Jane Austen', 'Someone'], first_publish_year: 1996 },
    ];
    fake.byTitle['Dune'] = [{ title: 'Dune', author_name: ['Frank Herbert'], first_publish_year: 1965 }];
    fake.byTitle['Neuromancer'] = [{ title: 'Neuromancer', author_name: ['William Gibson'], first_publish_year: 1984 }];
    fake.throttle['title:Neuromancer'] = 2;
    fake.byTitle['Middlemarch'] = [{ title: 'Middlemarch', author_name: ['George Eliot'], first_publish_year: 1871 }];
    fake.byTitle['Foundation'] = [{ title: 'Foundation', subtitle: 'The Foundation Trilogy', author_name: ['Isaac Asimov'], first_publish_year: 1951 }];
    const lib = [
      withIsbn(1, 'Dune', 'Frank Herbert', '9780441013593', { year: '1999' }),   // has a year: never asked
      withIsbn(2, 'Dune', 'Frank Herbert', '9780441013593'),                    // by ISBN
      withIsbn(3, 'Some Book', 'A. Writer', '9780000000019'),                   // edition fallback
      bk(4, 'The Hobbit', 'Tolkien, J.R.R.'),                                    // title + author, years within 2
      bk(5, 'Emma', 'Jane Austen'),                                              // ambiguous
      bk(6, 'Dune', 'Someone Else'),                                             // author doesn't match
      bk(7, 'Untitled Notes', ''),                                               // nothing to match on
      bk(8, 'Neuromancer', 'William Gibson'),                                    // 429 twice, then answers
      bk(9, 'Middlemarch', 'George Eliot'),                                      // typed during the run
      bk(10, 'Foundation: The Foundation Trilogy', 'Isaac Asimov'),              // baked-in subtitle
    ];
    const { page, errors } = await open(browser, lib, fake);
    allErrors.push(errors);

    await page.click('#settingsBtn'); await page.click('#settingsYearFillBtn');
    const intro = await page.textContent('#yearFillBody');
    check('the ⋯ menu opens the tool, counting the books with no year', /9 books have no year/.test(intro) && await page.isVisible('#yearFillStart'), intro);

    // Middlemarch: the user types a year while Open Library is still answering.
    let release;
    const gate = new Promise(r => { release = r; });
    fake.hook = async key => { if (key === 'title:Middlemarch') await gate; };
    await page.click('#yearFillStart');
    await page.waitForFunction(() => readYearFill() && readYearFill().results[1700000000008], null, { timeout: 15000 });
    const midYears = await years(page);
    check('nothing is written while the run is going (one batch at the end)', midYears[2] === '' && midYears[4] === '', J(midYears));
    check('progress shows, with a Stop button', await page.isVisible('#yearFillStop') && /found/.test(await page.textContent('#yearFillBody')));
    await page.evaluate(() => { const b = books.find(x => x.id === 1700000000009); b.year = '1872'; save(); });
    await stubPush(page);
    release();
    await runToEnd(page);

    const y = await years(page);
    check('a typed year is untouched and never asked about', y[1] === '1999' && fake.calls.filter(c => c === 'isbn:9780441013593').length === 1, J(fake.calls));
    check('by ISBN: the work\'s first-published year', y[2] === '1965', y[2]);
    check('no work year: the edition\'s date', y[3] === '2003', y[3]);
    check('by title + author ("Tolkien, J.R.R."): the earliest of close years', y[4] === '1937', y[4]);
    check('years far apart are not guessed', y[5] === '', y[5]);
    check('an exact title by another author is not taken', y[6] === '', y[6]);
    check('no ISBN and no author: skipped without asking', y[7] === '' && !fake.calls.some(c => c.includes('Untitled')), J(fake.calls));
    check('429s back off and retry until answered', y[8] === '1984' && fake.calls.filter(c => c === 'title:Neuromancer').length === 3, J(fake.calls));
    check('a year typed during the run wins', y[9] === '1872', y[9]);
    check('a baked-in "Title: Subtitle" matches the title before the colon', y[10] === '1951', y[10]);

    const pushes = await page.evaluate(() => window.__pushes);
    check('ONE sync push for the whole fill', J(pushes) === J([['books', 10]]), J(pushes));
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('myLibrary')).filter(b => b.year).length);
    check('…and it is stored', stored === 7, stored);

    const upd = await page.evaluate(() => { const at = updatedAtOf('books'); return books.map(b => [b.id - 1700000000000, at(b) === b.id]); });
    check('the bulk fill does not move books up "Recently updated"', upd.filter(([n]) => [2, 3, 4, 8, 10].includes(n)).every(([, same]) => same), J(upd));
    check('…but the year typed during the run does', upd.find(([n]) => n === 9)[1] === false, J(upd));
    const ts = await page.evaluate(() => stampsFor('books')[1700000000002]);
    check('the filled year is stamped for sync, with its quiet twin', ts && ts.year > 0 && ts['~year'] === ts.year, J(ts));
    const snap = await page.evaluate(() => syncSnapshot('books').find(r => r.id === 1700000000002)._ts);
    check('…which travels with the record', snap && snap['~year'] === snap.year, J(snap));

    const report = await page.evaluate(() => {
      const g = n => [...document.querySelectorAll(`#yearFillBody [data-group="${n}"] li`)].map(li => +li.dataset.id - 1700000000000);
      return { summary: document.getElementById('yearFillSummary').textContent.replace(/\s+/g, ' ').trim(),
        edition: g('edition'), ambiguous: g('ambiguous'), notfound: g('notfound'), noinfo: g('noinfo'), error: g('error'),
        buttons: [...document.querySelectorAll('#yearFillBody [data-group="ambiguous"] button')].map(b => b.textContent) };
    });
    check('the summary counts what was filled and what was not', /Done\. 5 filled · 1 to pick · 1 not found · 1 skipped/.test(report.summary), report.summary);
    check('unresolved books are listed by reason', J([report.edition, report.ambiguous, report.notfound, report.noinfo, report.error]) === J([[3], [5], [6], [7], []]), J(report));
    check('an ambiguous book offers its years to pick', J(report.buttons) === J(['1815', '1996']), J(report.buttons));

    await page.click('#yearFillBody [data-group="ambiguous"] button:has-text("1815")');
    check('picking a year writes it', (await years(page))[5] === '1815');
    check('…and it leaves the list', await page.locator('#yearFillBody [data-group="ambiguous"]').count() === 0);

    // Every listed book has a year field: type a missing year, or correct one.
    const row = n => `#yearFillBody li[data-id="${1700000000000 + n}"] .yf-year`;
    const filledIds = await page.evaluate(() => [...document.querySelectorAll('#yearFillBody [data-group="filled"] li')].map(li => +li.dataset.id - 1700000000000));
    check('years filled from Open Library are listed, to correct (one picked, or typed during the run, is settled)', J(filledIds.sort((a, b) => a - b)) === J([2, 4, 8, 10]), J(filledIds));
    check('…each field showing the book\'s year', await page.inputValue(row(10)) === '1951' && await page.inputValue(row(6)) === '');
    await stubPush(page);
    await page.locator('#yearFillBody [data-group="notfound"]').evaluate(d => { d.open = true; });
    await page.fill(row(6), '1970'); await page.press(row(6), 'Tab');
    check('a year typed for a book not found is saved', (await years(page))[6] === '1970');
    check('…as an ordinary edit: pushed, and counted for "Recently updated"',
      (await page.evaluate(() => window.__pushes.length)) === 1 && await page.evaluate(() => { const b = books.find(x => x.id === 1700000000006); return updatedAtOf('books')(b) > b.id; }));
    check('…and the row stays, marked saved', await page.locator(row(6)).evaluate(e => e.classList.contains('yf-saved')));
    await page.locator('#yearFillBody [data-group="filled"]').evaluate(d => { d.open = true; });
    await page.fill(row(10), '1950'); await page.press(row(10), 'Tab');
    check('a filled year can be corrected', (await years(page))[10] === '1950');
    await page.locator('#yearFillBody [data-group="noinfo"]').evaluate(d => { d.open = true; });
    await page.fill(row(7), 'abc'); await page.press(row(7), 'Tab');
    check('a field that is not a year is flagged and not saved',
      (await years(page))[7] === '' && await page.locator(row(7)).getAttribute('aria-invalid') === 'true', await page.inputValue(row(7)));
    await page.fill(row(6), ''); await page.press(row(6), 'Tab');
    check('clearing a field clears the year', (await years(page))[6] === '');
    await page.fill(row(6), '1970'); await page.press(row(6), 'Tab');

    // Close and reopen: books given a year here have left the report.
    await page.click('#yearFillBody button:has-text("Close")');
    await page.evaluate(() => openYearFill());
    const listed = await page.evaluate(() => [...document.querySelectorAll('#yearFillBody li[data-id]')].map(li => +li.dataset.id - 1700000000000).sort((a, b) => a - b));
    check('after Close, books given a year in the report are gone from it', !listed.includes(6) && !listed.includes(10) && !listed.includes(5), J(listed));
    check('…and the rest stay, a rejected entry included', J(listed) === J([2, 3, 4, 7, 8]), J(listed));
    const sum2 = (await page.textContent('#yearFillSummary')).replace(/\s+/g, ' ');
    check('…and leave the counts', !/not found/.test(sum2) && !/to pick/.test(sum2) && /1 skipped/.test(sum2), sum2);
    // A year given anywhere else (the edit form, an older version of this
    // report that kept no mark) settles a book too; a filled one stays listed
    // until its year differs from the one the run wrote.
    await page.evaluate(() => {
      const st = readYearFill(); delete st.results[1700000000010].typed; writeYearFill(st);   // as an older version left it
      books.find(x => x.id === 1700000000007).year = '2001';
      books.find(x => x.id === 1700000000003).year = '2004';
      save(); paintYearFill();
    });
    const listed2 = await page.evaluate(() => [...document.querySelectorAll('#yearFillBody li[data-id]')].map(li => +li.dataset.id - 1700000000000).sort((a, b) => a - b));
    check('a year given outside the report settles a book too (not found, skipped, edition changed)', J(listed2) === J([2, 4, 8]), J(listed2));
    const sum3 = (await page.textContent('#yearFillSummary')).replace(/\s+/g, ' ');
    check('…and it leaves the counts', !/skipped/.test(sum3), sum3);

    // A settled book whose year is later cleared is listed again.
    await page.evaluate(() => { books.find(x => x.id === 1700000000006).year = ''; save(); paintYearFill(); });
    check('…unless its year is cleared again', await page.locator(row(6)).count() === 1);

    // Undo takes the bulk fill back (the pick was its own save, after it).
    const undoLabel = await page.evaluate(() => _undo.map(u => u.label));
    check('the fill can be undone', undoLabel.some(l => /fill 5 first-published years/.test(l)), J(undoLabel));
    await page.evaluate(() => { _undo.length && undoLast(); });
    const u = await years(page);
    check('Undo clears the filled years and keeps typed ones', u[2] === '' && u[4] === '' && u[1] === '1999' && u[9] === '1872', J(u));

    // A real edit of a filled year counts as an update again.
    await page.evaluate(() => { const b = books.find(x => x.id === 1700000000002); b.year = '1965'; save(); });
    await page.evaluate(() => { const b = books.find(x => x.id === 1700000000002); b.year = '1966'; save(); });
    const moved = await page.evaluate(() => { const b = books.find(x => x.id === 1700000000002); return updatedAtOf('books')(b) > b.id; });
    check('a later hand edit of the year counts for "Recently updated"', moved);

    const again = await page.evaluate(() => { paintYearFill(); return !!document.getElementById('yearFillAgain'); });
    check('a finished run offers "Check again"', again);
    await page.close();
  }

  // ── 2. Closed mid-run: the next run picks up where it left off ─────
  {
    const fake = newFake();
    fake.byTitle['One'] = [{ title: 'One', author_name: ['Ann Author'], first_publish_year: 2001 }];
    fake.byTitle['Two'] = [{ title: 'Two', author_name: ['Ann Author'], first_publish_year: 2002 }];
    fake.byTitle['Three'] = [{ title: 'Three', author_name: ['Ann Author'], first_publish_year: 2003 }];
    fake.hook = async key => (key === 'title:Two' ? 'hang' : null);
    const { page, errors } = await open(browser, [bk(1, 'One', 'Ann Author'), bk(2, 'Two', 'Ann Author'), bk(3, 'Three', 'Ann Author')], fake);
    allErrors.push(errors);
    await page.evaluate(() => { openYearFill(); startYearFill(); });
    await page.waitForFunction(() => readYearFill() && Object.keys(readYearFill().results).length === 1, null, { timeout: 15000 });
    await page.reload(); await page.waitForTimeout(600); await stubPush(page);
    fake.hook = null; fake.calls.length = 0;
    check('a closed tab writes nothing yet', J(await years(page)) === J({ 1: '', 2: '', 3: '' }));
    await page.evaluate(() => openYearFill());
    const btn = await page.textContent('#yearFillStart');
    check('reopening offers to continue with what is left', /Continue \(2 left\)/.test(btn) && /interrupted/.test(await page.textContent('#yearFillBody')), btn);
    await page.click('#yearFillStart'); await runToEnd(page);
    check('…which asks only about the books not yet answered', J(fake.calls) === J(['title:Two', 'title:Three']), J(fake.calls));
    check('…and writes every year found, before and after the break, in one push',
      J(await years(page)) === J({ 1: '2001', 2: '2002', 3: '2003' }) && (await page.evaluate(() => window.__pushes.length)) === 1);
    await page.close();
  }

  // ── 3. Stop writes what was found so far ───────────────────────────
  {
    const fake = newFake();
    fake.byTitle['One'] = [{ title: 'One', author_name: ['Ann Author'], first_publish_year: 2001 }];
    let release; const gate = new Promise(r => { release = r; });
    fake.hook = async key => { if (key === 'title:Two') await gate; };
    const { page, errors } = await open(browser, [bk(1, 'One', 'Ann Author'), bk(2, 'Two', 'Ann Author'), bk(3, 'Three', 'Ann Author')], fake);
    allErrors.push(errors);
    await page.evaluate(() => { openYearFill(); startYearFill(); });
    await page.waitForFunction(() => readYearFill() && Object.keys(readYearFill().results).length === 1, null, { timeout: 15000 });
    await page.click('#yearFillStop');
    release();
    await runToEnd(page);
    const y = await years(page);
    check('Stop writes the years found so far', y[1] === '2001' && y[3] === '', J(y));
    check('…and says it stopped, offering to continue', /Stopped/.test(await page.textContent('#yearFillSummary')) && /Continue \(1 left\)/.test(await page.textContent('#yearFillStart')));
    await page.close();
  }

  // ── 4. Open Library not answering halts the run ────────────────────
  {
    const fake = newFake(); fake.fail = true;
    const lib = [1, 2, 3, 4, 5].map(n => bk(n, `Book ${n}`, 'Ann Author'));
    const { page, errors } = await open(browser, lib, fake);
    allErrors.push(errors);
    await page.evaluate(() => { openYearFill(); startYearFill(); });
    await runToEnd(page);
    const s = await page.textContent('#yearFillSummary');
    check('three books in a row unanswered stops the run', /isn't answering/.test(s) && fake.calls.length === 3 * 5, `${s} ${fake.calls.length}`);
    check('…and they are listed to retry, with nothing written', await page.locator('#yearFillBody [data-group="error"] li').count() === 3 && Object.values(await years(page)).every(v => v === ''));
    fake.fail = false; fake.calls.length = 0;
    await page.click('#yearFillStart'); await runToEnd(page);
    check('the next run asks those again, and the rest', fake.calls.length === 5, J(fake.calls));
    await page.close();
  }

  check('no page errors', allErrors.flat().length === 0, J(allErrors.flat()));
  await browser.close();
  process.exit(finish() ? 1 : 0);
})().catch(crash);
