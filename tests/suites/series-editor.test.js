// Series and sub-series on Books, Movies & TV and Games, and the series
// editor (js/app/series-editor.js): the forms' fields, cards and detail
// sheets, search, the selection bar's "Series…" and "Remove series", and the
// editor's ordering — ↑ ↓, dragging a card, sub-series numbering, bringing
// in the rest of a series, and taking titles out.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const bk = (n, title, extra = {}) => ({ id: 1700000000000 + n, title, author: 'Brandon Sanderson', status: 'want', copies: [{ id: 'c', format: 'ebook' }], ...extra });
const BOOKS = [
  bk(1, 'The Final Empire', { series: 'Cosmere #1', subseries: 'Mistborn #1' }),
  bk(2, 'The Well of Ascension', { series: 'Cosmere #2', subseries: 'Mistborn #2' }),
  bk(3, 'The Way of Kings', { series: 'Cosmere #3' }),
  bk(4, 'Elantris'),
  bk(5, 'Warbreaker'),
  bk(6, 'Steelheart', { series: 'Reckoners #1', ignoredGaps: [2] }),
];
const MEDIA = [
  { id: 1700000000101, title: 'Iron Man', type: 'movie', status: 'watched', copies: [{ format: 'bluray' }] },
  { id: 1700000000102, title: 'The Avengers', type: 'movie', status: 'watched', copies: [{ format: 'bluray' }] },
  { id: 1700000000103, title: 'Thor', type: 'movie', status: 'want', copies: [{ format: 'dvd' }] },
];
const GAMES = [
  { id: 1700000000201, title: 'Mass Effect 2', status: 'completed', copies: [{ id: 'a', platform: 'pc', store: 'steam' }] },
  { id: 1700000000202, title: 'Mass Effect', status: 'completed', copies: [{ id: 'b', platform: 'pc', store: 'steam' }] },
];

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route(/openlibrary\.org|themoviedb/, r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => d.accept());
  await page.addInitScript(([b, m, g]) => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify(b)); localStorage.setItem('mediaLibrary', JSON.stringify(m));
    localStorage.setItem('videoGames', JSON.stringify(g)); localStorage.setItem('bookWishlist', '[]');
    localStorage.setItem('activeTab', 'books'); localStorage.setItem('viewMode', 'card');
  }, [BOOKS, MEDIA, GAMES]);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(800);
  const rec = (kind, id) => page.evaluate(([k, id]) => collectionArray(k).find(r => r.id === id), [kind, id]);
  const sers = (kind, ids) => page.evaluate(([k, ids]) => ids.map(id => { const r = collectionArray(k).find(x => x.id === id); return [r.series || '', r.subseries || '']; }), [kind, ids]);
  const cards = () => page.locator('#sedList .sed-card .sed-title').allInnerTexts();
  const nums = () => page.locator('#sedList .sed-card .sed-num').allInnerTexts();
  const B = n => 1700000000000 + n;

  // ── 1. The model ───────────────────────────────────────────────────
  const n = await page.evaluate(() => ({
    sub: normalizeBook({ id: 1, title: 'X', series: '  Cosmere  #4 ', subseries: 'Mistborn #2' }),
    orphan: normalizeBook({ id: 1, title: 'X', subseries: 'Mistborn' }),
    film: normalizeMediaItem({ id: 1, title: 'X', series: 'MCU #1', subseries: 'Phase One #1' }),
    bare: normalizeVideoGame({ id: 1, title: 'X', copies: [{ platform: 'pc' }] }),
    line: seriesLine({ series: 'Cosmere #4', subseries: 'Mistborn #2' }),
  }));
  check('a book keeps its series and sub-series, tidied', n.sub.series === 'Cosmere #4' && n.sub.subseries === 'Mistborn #2', J(n.sub));
  check('a sub-series needs a series', !('subseries' in n.orphan), J(n.orphan));
  check('films have them too', n.film.series === 'MCU #1' && n.film.subseries === 'Phase One #1');
  check('a game without one stores neither field', !('series' in n.bare) && !('subseries' in n.bare), J(n.bare));
  check('shown as one line', n.line === 'Cosmere #4 · Mistborn #2');

  // ── 2. Cards, detail and search ────────────────────────────────────
  check('a book card shows series and sub-series', (await page.locator('#booksGrid .book-card', { hasText: 'The Final Empire' }).innerText()).includes('Cosmere #1 · Mistborn #1'));
  await page.fill('#searchInput', 'mistborn'); await page.waitForTimeout(400);
  check('search finds a book by its sub-series', J((await page.locator('#booksGrid .book-title').allInnerTexts()).sort()) === J(['The Final Empire', 'The Well of Ascension']));
  await page.fill('#searchInput', ''); await page.waitForTimeout(300);

  // ── 3. The form ────────────────────────────────────────────────────
  await page.evaluate(id => openEditModal(id), B(2));
  check('the book form shows the sub-series', await page.inputValue('#f-subseries') === 'Mistborn' && await page.inputValue('#f-subseriesIndex') === '2');
  await page.fill('#f-subseries', 'mistborn era one'); await page.click('button[onclick="saveBook()"]'); await page.waitForTimeout(200);
  check('…and saves it', (await rec('books', B(2))).subseries === 'mistborn era one #2', (await rec('books', B(2))).subseries);
  await page.evaluate(id => openEditModal(id), B(2));
  await page.fill('#f-subseries', 'Mistborn'); await page.click('button[onclick="saveBook()"]'); await page.waitForTimeout(200);

  await page.evaluate(() => switchTab('media')); await page.waitForTimeout(200);
  await page.evaluate(id => openMediaModal(id), 1700000000101);
  await page.fill('#m-series', 'Marvel Cinematic Universe'); await page.fill('#m-seriesIndex', '1');
  await page.fill('#m-subseries', 'Phase One'); await page.fill('#m-subseriesIndex', '1');
  await page.click('#mediaModal button[onclick="saveMediaItem()"]'); await page.waitForTimeout(200);
  const im = await rec('media', 1700000000101);
  check('the film form saves a series and sub-series', im.series === 'Marvel Cinematic Universe #1' && im.subseries === 'Phase One #1', J(im));
  check('a film card shows them', (await page.locator('#altContent .book-card', { hasText: 'Iron Man' }).innerText()).includes('Marvel Cinematic Universe #1 · Phase One #1'));
  await page.evaluate(id => openMediaModal(id), 1700000000103);
  await page.fill('#m-series', 'marvel cinematic universe');
  await page.click('#mediaModal button[onclick="saveMediaItem()"]'); await page.waitForTimeout(200);
  check('a name typed in other capitals takes the library\'s spelling', (await rec('media', 1700000000103)).series === 'Marvel Cinematic Universe', (await rec('media', 1700000000103)).series);

  // ── 4. The editor from the selection bar (films) ───────────────────
  await page.evaluate(() => startBulk('media', [1700000000102]));
  await page.click('#bulkSeriesBtn'); await page.waitForTimeout(150);
  check('Series… opens the editor with the selection', await page.locator('#seriesEdModal.open').count() === 1 && J(await cards()) === J(['The Avengers']));
  await page.fill('#sedName', 'Marvel Cinematic Universe'); await page.dispatchEvent('#sedName', 'input');
  check('…which it offers by name', /Add the other 2 titles/.test(await page.locator('#sedRest').innerText()), await page.locator('#sedRest').innerText());
  await page.click('#sedRest button'); await page.waitForTimeout(100);
  check('…in their order, the new one last', J(await cards()) === J(['Iron Man', 'Thor', 'The Avengers']), J(await cards()));
  // Thor: up/down
  await page.locator('#sedList .sed-card', { hasText: 'Thor' }).locator('button[aria-label="Move down"]').click();
  check('↓ moves a card down', J(await cards()) === J(['Iron Man', 'The Avengers', 'Thor']), J(await cards()));
  check('numbers follow the order', J(await nums()) === J(['#1', '#2', '#3']));
  await page.locator('#sedList .sed-card', { hasText: 'Thor' }).locator('input[data-sub-for]').fill('Phase One');
  await page.locator('#sedList .sed-card', { hasText: 'The Avengers' }).locator('input[data-sub-for]').fill('Phase One');
  await page.click('#seriesEdModal button:has-text("Save")'); await page.waitForTimeout(200);
  const mcu = await sers('media', [1700000000101, 1700000000102, 1700000000103]);
  check('saved: series numbered in order, sub-series numbered on their own', J(mcu) === J([
    ['Marvel Cinematic Universe #1', 'Phase One #1'], ['Marvel Cinematic Universe #2', 'Phase One #2'], ['Marvel Cinematic Universe #3', 'Phase One #3']]), J(mcu));
  check('the editor closes; still selecting', await page.locator('#seriesEdModal.open').count() === 0 && await page.evaluate(() => bulkActive()));
  await page.evaluate(() => endBulk());

  // ── 5. From a detail sheet, with a drag (books) ────────────────────
  await page.evaluate(() => switchTab('books')); await page.waitForTimeout(200);
  await page.evaluate(id => openDetail('books', id), B(3));
  await page.click('#detailBody [data-series-edit]'); await page.waitForTimeout(150);
  check('the series line on a detail sheet opens the whole series', J(await cards()) === J(['The Final Empire', 'The Well of Ascension', 'The Way of Kings']), J(await cards()));
  // drag The Way of Kings to the top
  const handle = page.locator('#sedList .sed-card', { hasText: 'The Way of Kings' }).locator('.sed-handle');
  const top = await page.locator('#sedList .sed-card').first().boundingBox();
  const hb = await handle.boundingBox();
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2); await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2 - (hb.y - top.y + 20) * i / 8);
  await page.mouse.up(); await page.waitForTimeout(100);
  check('dragging a card by its handle moves it', J(await cards()) === J(['The Way of Kings', 'The Final Empire', 'The Well of Ascension']), J(await cards()));
  await page.click('#seriesEdModal button:has-text("Save")'); await page.waitForTimeout(200);
  const cos = await sers('books', [B(3), B(1), B(2)]);
  check('saved in the dragged order; the sub-series keeps its own order', J(cos) === J([['Cosmere #1', ''], ['Cosmere #2', 'Mistborn #1'], ['Cosmere #3', 'Mistborn #2']]), J(cos));

  // ── 6. New series from the bar, unnumbered, and ✕ ──────────────────
  await page.evaluate(ids => startBulk('books', ids), [B(5), B(4)]);
  await page.click('#bulkSeriesBtn'); await page.waitForTimeout(150);
  check('titles in no series: an empty name, in the order selected', await page.inputValue('#sedName') === '' && J(await cards()) === J(['Warbreaker', 'Elantris']));
  await page.click('#seriesEdModal button:has-text("Save")'); await page.waitForTimeout(100);
  check('saving needs a name', await page.locator('#seriesEdModal.open').count() === 1);
  await page.fill('#sedName', 'cosmere'); await page.dispatchEvent('#sedName', 'input');
  await page.click('#sedRest button');
  check('naming an existing series can bring its 3 in', (await cards()).length === 5, J(await cards()));
  await page.locator('#sedList .sed-card', { hasText: 'Warbreaker' }).locator('button[title="Take out of the series"]').click();
  await page.click('label.bulk-check'); // numbering off
  await page.click('#seriesEdModal button:has-text("Save")'); await page.waitForTimeout(200);
  const after = await sers('books', [B(4), B(5), B(3)]);
  check('unnumbered: the library\'s spelling, numbers kept, none for a newcomer; ✕ leaves it out', J(after) === J([['Cosmere', ''], ['', ''], ['Cosmere #1', '']]), J(after));
  await page.evaluate(() => endBulk());

  // ── 7. Remove series ───────────────────────────────────────────────
  await page.evaluate(ids => startBulk('books', ids), [B(6), B(1)]);
  await page.click('#bulkNoSeriesBtn'); await page.waitForTimeout(200);
  const gone = await Promise.all([rec('books', B(6)), rec('books', B(1))]);
  check('Remove series clears series and sub-series', gone.every(r => !r.series && !r.subseries), J(gone.map(r => [r.series, r.subseries])));
  check('…and a series\'s ignored gaps go with it', !(gone[0].ignoredGaps || []).length);
  await page.evaluate(() => endBulk());

  // ── 8. Games, and the editor's own "Remove from series" ────────────
  await page.evaluate(() => { switchTab('games'); startBulk('games', [1700000000202, 1700000000201]); }); await page.waitForTimeout(200);
  await page.click('#bulkSeriesBtn'); await page.fill('#sedName', 'Mass Effect');
  await page.click('#seriesEdModal button:has-text("Save")'); await page.waitForTimeout(200);
  const me = await sers('games', [1700000000202, 1700000000201]);
  check('games: numbered in the order selected', J(me) === J([['Mass Effect #1', ''], ['Mass Effect #2', '']]), J(me));
  check('a game card shows its series', (await page.locator('#altContent .book-card', { hasText: 'Mass Effect 2' }).innerText()).includes('Mass Effect #2'));
  await page.click('#bulkSeriesBtn'); await page.waitForTimeout(100);
  await page.click('#seriesEdModal button:has-text("Remove from series")'); await page.waitForTimeout(200);
  check('the editor\'s Remove from series empties it', J(await sers('games', [1700000000202, 1700000000201])) === J([['', ''], ['', '']]));
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('videoGames')));
  check('…and stores no empty fields', stored.every(g => !('series' in g) && !('subseries' in g)), J(stored));

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
