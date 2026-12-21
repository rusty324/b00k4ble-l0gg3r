// "Got it" on a wishlist book with a Goodreads link (js/app/goodreads-fill.js):
// the link's id finds the book on Open Library (id_goodreads), or failing
// that the wishlist title and author do; the form gets title, author, series,
// genres and year, the saved book gets the work's description, and the
// Goodreads link is dropped. No match keeps the link and says so.
const { launch, BASE, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
const DESC = 'Roshar is a world of stone and storms. Uncanny tempests of incredible power sweep across the rocky terrain so frequently that they have shaped ecology and civilization alike.';

const WISH = [
  { id: 1700000000001, type: 'book', title: 'way of kings', creator: 'sanderson',
    links: ['https://www.goodreads.com/book/show/7235533-the-way-of-kings', 'https://www.audible.com/pd/B003P2WO5E'] },
  { id: 1700000000002, type: 'book', title: 'Piranesi', creator: 'Susanna Clarke',
    links: ['https://www.goodreads.com/en/book/show/50202953'] },
  { id: 1700000000003, type: 'book', title: 'Unfindable Pamphlet', creator: 'Nobody',
    links: ['https://www.goodreads.com/book/show/999-unfindable'] },
  { id: 1700000000004, type: 'book', title: 'Plain Book', creator: 'Someone', links: ['https://bookshop.org/p/books/plain'] },
];

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 900 } });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route('**/covers.openlibrary.org/**', r => r.abort());
  await ctx.route('**/api.audnex.us/**', r => r.abort()); await ctx.route('**/googleapis.com/**', r => r.abort());
  await ctx.route('**/wikipedia.org/**', r => r.abort());
  const asked = [];
  const json = (r, body, status = 200) => r.fulfill({ status, contentType: 'application/json', body: J(body) });
  await ctx.route('**/openlibrary.org/**', r => {
    const u = new URL(r.request().url()); const q = u.searchParams.get('q') || '', t = u.searchParams.get('title') || '';
    asked.push(u.pathname + (q ? ' q=' + q : '') + (t ? ' title=' + t : ''));
    if (u.pathname === '/search.json') {
      if (q === 'id_goodreads:7235533') return json(r, { docs: [{ key: '/works/OL15358691W', title: 'The Way of Kings', author_name: ['Brandon Sanderson'],
        first_publish_year: 2010, cover_i: 8259447, isbn: ['0765326353', '9780765326355'], subject: ['Fiction', 'Fantasy', 'Epic fantasy'],
        editions: { docs: [{ key: '/books/OL24381160M', isbn: ['0765365278', '9780765365279'] }] } }] });
      if (t === 'Piranesi') return json(r, { docs: [{ key: '/works/OL20893680W', title: 'Piranesi Companion', author_name: ['Someone Else'] },
        { key: '/works/OL20893680W', title: 'Piranesi', author_name: ['Susanna Clarke'], first_publish_year: 2020, subject: ['Fantasy'] }] });
      return json(r, { docs: [] });
    }
    if (u.pathname === '/isbn/9780765365279.json') return json(r, { title: 'The Way of Kings', series: ['The Stormlight Archive #1'] });
    if (u.pathname === '/works/OL15358691W.json') return json(r, { description: { value: DESC } });
    if (u.pathname === '/works/OL20893680W.json') return json(r, { description: 'Piranesi lives in the House. Perhaps he always has. In his notebooks he records its wonders.' });
    return json(r, {}, 404);
  });
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(w => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('bookWishlist', JSON.stringify(w));
    for (const k of ['myLibrary', 'mediaLibrary', 'videoGames']) localStorage.setItem(k, '[]');
    localStorage.setItem('activeTab', 'wishlist');
  }, WISH);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(700);
  const got = async title => {
    if (!(await page.evaluate(() => activeTab === 'wishlist'))) { await page.click('.tab[data-tab="wishlist"]'); await page.waitForTimeout(250); }
    await page.locator('#wishlistListWrap .book-row', { hasText: title }).locator('button', { hasText: 'Got it' }).click();
    await page.waitForSelector('#modal.open'); await page.waitForTimeout(500);
  };
  const form = () => page.evaluate(() => ({ title: document.getElementById('f-title').value, author: document.getElementById('f-author').value,
    series: document.getElementById('f-series').value, index: document.getElementById('f-seriesIndex').value,
    year: document.getElementById('f-year').value, cover: document.getElementById('f-coverUrl').value,
    genre: getGenreValues('f-genre'), links: [...(_linkPills.f || [])],
    isbns: bookCopiesForSave().map(c => c.isbn).filter(Boolean), hint: document.getElementById('olHint')?.textContent || '' }));
  const save = async () => { await page.click('button[onclick="saveBook()"]'); await page.waitForTimeout(400); };

  // ── Found by Goodreads id ───────────────────────────────────────────
  await got('way of kings');
  let f = await form();
  check('the Goodreads id is looked up on Open Library', asked.some(a => a === '/search.json q=id_goodreads:7235533'), J(asked));
  check('title and author come from the match', f.title === 'The Way of Kings' && f.author === 'Brandon Sanderson', J(f));
  check('series and number come from the matched edition', f.series === 'The Stormlight Archive' && f.index === '1', J(f));
  check('genres come from its subjects', f.genre.some(g => /fantasy/i.test(g)), J(f.genre));
  check('first-published year and cover are filled', f.year === '2010' && /8259447/.test(f.cover), J(f));
  check('the Goodreads link is dropped; other links stay', f.links.length === 1 && f.links[0].includes('audible.com'), J(f.links));
  check('the ISBN is not put on a copy (it is Goodreads\' edition, not yours)', f.isbns.length === 0, J(f.isbns));
  await save();
  let b = await page.evaluate(() => books.find(x => x.title === 'The Way of Kings'));
  check('the saved book has the work\'s description', !!b && b.blurb && b.blurb.startsWith('Roshar') && b.blurbSource === 'Open Library', J(b));
  check('…and no Goodreads link', !!b && !(b.links || []).some(u => u.includes('goodreads')), J(b && b.links));
  check('it left the wishlist', await page.evaluate(() => !bookWishlist.some(w => w.id === 1700000000001)));

  // ── Not indexed by id: wishlist title and author, title must match ─
  await got('Piranesi');
  f = await form();
  check('an id Open Library lacks falls back to the title and author', asked.some(a => a.startsWith('/search.json title=Piranesi')) && f.title === 'Piranesi' && f.author === 'Susanna Clarke' && f.year === '2020', J(f));
  check('…and drops the Goodreads link', f.links.length === 0, J(f.links));
  await save();
  b = await page.evaluate(() => books.find(x => x.title === 'Piranesi'));
  check('…and keeps the description', !!b && /^Piranesi lives/.test(b.blurb || ''), J(b));

  // ── No match ────────────────────────────────────────────────────────
  await got('Unfindable Pamphlet');
  f = await form();
  check('no match keeps the wishlist\'s own title and the Goodreads link', f.title === 'Unfindable Pamphlet' && f.links.length === 1 && f.links[0].includes('goodreads'), J(f));
  check('…and says so', /Could not find/.test(f.hint), f.hint);
  await page.evaluate(() => closeModal()); await page.waitForTimeout(250);

  // ── No Goodreads link: no lookup ───────────────────────────────────
  const before = asked.length;
  await got('Plain Book');
  f = await form();
  check('a book without a Goodreads link is not looked up', asked.length === before && f.title === 'Plain Book' && f.links.length === 1, J(asked.slice(before)));
  await page.evaluate(() => closeModal());

  const ids = await page.evaluate(() => ['https://www.goodreads.com/book/show/7235533-the-way-of-kings', 'https://goodreads.com/en/book/show/50202953',
    'https://m.goodreads.com/book/show/12.Title', 'https://www.goodreads.com/author/show/38550', 'https://bookshop.org/x'].map(goodreadsId));
  check('Goodreads book ids are read from the usual link shapes, and only book links', J(ids) === J(['7235533', '50202953', '12', '', '']), J(ids));

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
