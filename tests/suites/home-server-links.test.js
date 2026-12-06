// "Where I own this" links to servers at home — Audiobookshelf, Calibre-Web,
// Jellyfin. Part 1: the app names such a link by the shape of its address (it
// has no fixed domain). Part 2: scan_library.py and scan_jellyfin.py write the
// links (tests/py/home_servers.py runs them against fake servers).
const { launch, BASE, REPO, reporter } = require('../lib');
const { spawnSync } = require('child_process');
const path = require('path');
const { check, finish, crash } = reporter();
const J = JSON.stringify;

(async () => {
  // ── 1. The app ────────────────────────────────────────────────────
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  const LINKS = ['http://192.168.1.20:13378/item/li_abc123', 'https://abs.example.com/audiobookshelf/item/li_x-y_z',
    'http://nas.lan:8083/book/7', 'http://nas.lan:8083/read/7/epub', 'http://nas.lan:8096/web/index.html#!/details?id=0a1b2c',
    'http://nas.lan:8096/web/#/details?id=0a1b2c&serverId=s'];
  await page.addInitScript(l => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify([{ id: 1700000000001, title: 'Dune', author: 'Frank Herbert', copies: [{ format: 'audio' }], links: l.slice(0, 3) }]));
    for (const k of ['mediaLibrary', 'videoGames', 'bookWishlist']) localStorage.setItem(k, '[]');
    localStorage.setItem('activeTab', 'books'); localStorage.setItem('viewMode', 'card');
  }, LINKS);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(800);

  const names = await page.evaluate(l => l.map(linkServiceName), LINKS);
  check('each home-server address is named for its service, on any host, port or path prefix',
    J(names) === J(['Audiobookshelf', 'Audiobookshelf', 'Calibre', 'Calibre', 'Jellyfin', 'Jellyfin']), J(names));
  const others = await page.evaluate(() => [
    'https://www.amazon.com/book/12345', 'https://www.goodreads.com/book/show/1', 'http://nas.lan/book/abc',
    'http://nas.lan/item/12', 'http://nas.lan:8096/web/index.html#!/home', 'https://evil.example/?u=http://x/item/li_a',
    'http://192.168.1.20:13378/',
  ].map(linkServiceName));
  check('everything else is named as before: a known store keeps its name, an unknown page keeps its host',
    J(others) === J(['Amazon', 'Goodreads', 'nas.lan', 'nas.lan', 'nas.lan', 'evil.example', '192.168.1.20']), J(others));

  await page.evaluate(() => openEditModal(1700000000001));
  const pills = await page.locator('#f-links-pills .link-pill .genre-pill-text').allTextContents();
  check('the book form shows them as pills with those names (two from one service say which)',
    J(pills) === J(['Audiobookshelf · li_abc123', 'Audiobookshelf · li_x-y_z', 'Calibre']), J(pills));
  const btns = await page.evaluate(() => renderLinkButtons(['http://192.168.1.20:13378/item/li_abc123']));
  check('the detail view button reads "Open on Audiobookshelf" and opens in a new tab',
    /title="Open on Audiobookshelf"/.test(btns) && /target="_blank"/.test(btns) && /href="http:\/\/192\.168\.1\.20:13378\/item\/li_abc123"/.test(btns), btns);
  check('no script errors', errors.length === 0, errors.join(' | '));
  await browser.close();

  // ── 2. The scanners ───────────────────────────────────────────────
  const py = spawnSync('python3', ['-B', path.join(REPO, 'tests/py/home_servers.py')], { encoding: 'utf8' });
  let r;
  try { r = JSON.parse(py.stdout); } catch { check('the scanner checks ran', false, (py.stdout + py.stderr).slice(0, 400)); process.exit(finish() ? 1 : 0); }
  const A = r.a;
  check('Calibre books get a Calibre-Web link (trailing slash on the address is fine)', r.a_status === 0 && J(A.Neuromancer.links) === J(['http://nas.lan:8083/book/9']), J(A.Neuromancer.links));
  check('an ABS item gets a link from its folder name', J(A['Project Hail Mary'].links) === J(['http://nas.lan:13378/item/li_proj2']), J(A['Project Hail Mary'].links));
  check('a book in both gets both links, and is one book',
    J(A.Dune.links) === J(['http://nas.lan:8083/book/7', 'http://nas.lan:13378/item/li_dune1']) && J(A.Dune.formats) === J(['audio', 'ebook']), J(A.Dune));
  check('without addresses given, no book has a links field (as before)', r.n_has_links === false);

  const P = r.api;
  check('with a token the ABS API is read — only the book libraries', r.api_status === 0 && r.api_seen.length === 2 && r.api_seen.every(u => !/lib_p/.test(u)), J(r.api_seen));
  check('an ebook kept only in ABS is an ebook, with its ABS link',
    J(P['Ebook Only On ABS'].formats) === J(['ebook']) && /\/item\/li_ebook$/.test(P['Ebook Only On ABS'].links[0]) && !P['Ebook Only On ABS'].narrator, J(P['Ebook Only On ABS']));
  check('an ABS item with audio and an epub is both, narrator kept', J(P['Both Kinds'].formats) === J(['audio', 'ebook']) && P['Both Kinds'].narrator === 'C. Reader', J(P['Both Kinds']));
  check('an ABS audiobook is audio only', J(P.Dune.formats) === J(['audio']));
  check('a rejected token stops the scan and writes nothing', r.bad_status !== 0 && r.bad_written === false, `status ${r.bad_status}, written ${r.bad_written}`);

  const M = r.m;
  check('re-scanning keeps a link typed in the app, adds the server link once, keeps your status and id',
    J(M.Dune.links) === J(['https://www.audible.com/pd/B002V0QK4C', 'http://nas.lan:8083/book/7']) && M.Dune.status === 'read' && M.Dune.id === 5, J(M.Dune));

  const F = r.jf;
  check('Jellyfin: a title is linked by TMDb id, and only to an item of the same type',
    r.jf_status === 0 && /details\?id=jf-movie-603$/.test((F['The Matrix'].links || [])[0] || '') && /details\?id=jf-show-603$/.test((F['Some Show'].links || []).slice(-1)[0] || ''), J([F['The Matrix'].links, F['Some Show'].links]));
  check('…keeping the links it already had', F['Some Show'].links[0] === 'https://www.netflix.com/title/1');
  check('…without a TMDb id, by title and year', /details\?id=jf-heat$/.test((F.HEAT.links || [])[0] || ''), J(F.HEAT));
  check('…a title Jellyfin lacks is left alone, and the extra Jellyfin item is only counted',
    !('links' in F['Not On Jellyfin']) && /linked 3 of 4 titles · 1 in Jellyfin not in your app/.test(r.jf_stderr), r.jf_stderr);
  check('the export wrapper survives, and the app names the result "Jellyfin"', J(r.jf_wrapper) === J({ lastUpdatedOn: 'x' }));
  check('writing over the input file, or having no key, is refused', r.jf_same_file_status !== 0 && r.jf_nokey_status !== 0);
  process.exit(finish() ? 1 : 0);
})().catch(crash);
