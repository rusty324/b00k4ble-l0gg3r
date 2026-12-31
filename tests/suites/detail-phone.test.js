// A book's details and the "new version" banner on a phone: values get the
// sheet's width, nothing breaks mid-word, and no label spills out of its box.
const { launch, BASE, reporter, shot } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;

const bk = (id, title, extra) => ({ id, title, author: 'Diana Wynne Jones', status: 'want', formats: ['physical'], ...extra });
const story = (title, n) => ({ title, series: `Chrestomanci #${n}`, book: true });
const BOOKS = [
  bk(1700000000001, 'The Chronicles of Chrestomanci, Volume 1', { stories: [story('Charmed Life', 1), story('The Lives of Christopher Chant', 4)] }),
  bk(1700000000002, 'The Chronicles of Chrestomanci, Volume 2', { series: 'Chrestomanci', year: '2001',
    stories: [story('The Magicians of Caprona', 2), story('Witch Week', 3)] }),
];

(async () => {
  const browser = await launch();
  const at = async width => {
    const ctx = await browser.newContext({ viewport: { width, height: 844 }, locale: 'en-US' });
    await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
    await ctx.route('**/api.github.com/**', r => r.abort());
    const page = await ctx.newPage();
    await page.addInitScript(b => {
      for (const k of ['mediaLibrary', 'videoGames', 'bookWishlist']) localStorage.setItem(k, '[]');
      localStorage.setItem('myLibrary', JSON.stringify(b)); localStorage.setItem('activeTab', 'books');
    }, BOOKS);
    await page.goto(BASE + '/index.html'); await page.waitForTimeout(700);
    return page;
  };

  for (const width of [320, 393, 1000]) {
    const page = await at(width), phone = width < 600;
    await page.evaluate(() => openDetail('books', 1700000000002)); await page.waitForTimeout(300);
    const g = await page.evaluate(() => {
      const dl = document.querySelector('#detailBody .detail-facts'), cs = getComputedStyle(dl);
      const inner = dl.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      // Words whose letters sit on more than one line.
      const broken = [], walk = document.createTreeWalker(dl, NodeFilter.SHOW_TEXT);
      for (let n; (n = walk.nextNode());) for (const m of n.data.matchAll(/\S+/g)) {
        const r = document.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length);
        if (new Set([...r.getClientRects()].map(x => Math.round(x.top))).size > 1) broken.push(m[0]);
      }
      const lines = el => { const r = document.createRange(); r.selectNodeContents(el); return new Set([...r.getClientRects()].map(x => Math.round(x.top))).size; };
      const dt = dl.querySelector('dt').getBoundingClientRect(), dd = dl.querySelector('dd').getBoundingClientRect();
      return { share: +(dd.width / inner).toFixed(2), stacked: dd.top >= dt.bottom - 1, broken,
        pills: [...dl.querySelectorAll('.story-read')].map(lines), align: [...dl.querySelectorAll('.set-link')].map(b => getComputedStyle(b).textAlign),
        overflow: dl.scrollWidth - dl.clientWidth };
    });
    await page.screenshot({ path: shot(`detail-${width}.png`) });
    check(`${width}px: ${phone ? 'values take the full width, under their labels' : 'labels stay beside their values'}`,
      phone ? g.stacked && g.share > 0.98 : !g.stacked, J(g));
    check(`${width}px: no word is broken across lines`, g.broken.length === 0 && g.overflow <= 0, J(g));
    check(`${width}px: "Not read" pills stay on one line`, g.pills.length === 2 && g.pills.every(n => n === 1), J(g.pills));
    check(`${width}px: story links read from the left, not centred`, g.align.every(a => a !== 'center'), J(g.align));

    await page.evaluate(() => { closeDetail(); showUpdateBanner(); }); await page.waitForTimeout(300);
    const b = await page.evaluate(() => {
      document.getAnimations().forEach(a => { try { a.finish(); } catch { /* endless */ } });
      const bar = document.getElementById('updateBanner'), box = bar.getBoundingClientRect();
      // clientWidth, not innerWidth: the app's 6px scrollbar takes up room in WebKit.
      const spill = [...bar.children].filter(el => {
        const r = document.createRange(); r.selectNodeContents(el);
        const t = r.getBoundingClientRect(), e = el.getBoundingClientRect();
        return t.left < e.left - 1 || t.right > e.right + 1 || e.right > box.right || e.left < box.left;
      }).map(el => el.textContent);
      return { left: Math.round(box.left), right: Math.round(document.documentElement.clientWidth - box.right), h: Math.round(box.height), spill };
    });
    await page.screenshot({ path: shot(`banner-${width}.png`) });
    check(`${width}px: the update banner's text and buttons stay inside it`, b.spill.length === 0, J(b));
    check(`${width}px: …and it is centred on the screen`, b.left >= 16 && Math.abs(b.left - b.right) <= 1, J(b));
    await page.context().close();
  }

  await browser.close();
  process.exit(finish() ? 1 : 0);
})().catch(crash);
