// Stories from anthologies in a series' arranged reading orders
// (js/app/reading-orders.js): a story of the series is added to the
// Chronological or Custom order in the arranger, takes its place among the
// books, and keeps it on the story itself (`customOrders` in the anthology's
// stories). Unadded stories stay out of the order; editing the anthology keeps
// a story's place unless its series changes; arranging does not push the
// anthology up "Recently updated".
const { launch, BASE, reporter, pickView } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;
let nextId = 1700000000001;
const bk = (title, series, extra = {}) => ({ id: nextId++, title, author: 'Ann Writer', status: 'want', formats: ['ebook'], ...(series ? { series } : {}), ...extra });
const BOOKS = [
  bk('One', 'Verse #1', { year: '2001', status: 'read' }), bk('Two', 'Verse #2', { year: '2002' }),
  bk('Three', 'Verse #3', { year: '2003' }), bk('Four', 'Verse #4', { year: '2004' }),
  bk('Tales', '', { author: 'Various', stories: [
    { title: 'Prelude', series: 'Verse #0.5', read: true },
    { title: 'Interlude', series: 'Verse #2.5' },
    { title: 'Elsewhere', series: 'Other #1' } ] }),
];
const ID = Object.fromEntries(BOOKS.map(b => [b.title, b.id]));

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.route('**/fonts.g**', r => r.abort()); await ctx.route('**/data/*.json', r => r.abort());
  await ctx.route('**/api.github.com/**', r => r.abort()); await ctx.route('**/openlibrary.org/**', r => r.abort());
  await ctx.route('**/googleapis.com/**', r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => d.accept());
  await page.addInitScript(b => {
    if (sessionStorage.getItem('s')) return; sessionStorage.setItem('s', '1');
    localStorage.setItem('myLibrary', JSON.stringify(b)); localStorage.setItem('mediaLibrary', '[]');
    localStorage.setItem('videoGames', '[]'); localStorage.setItem('bookWishlist', '[]');
    localStorage.setItem('activeTab', 'books'); localStorage.setItem('viewMode', 'card');
  }, BOOKS);
  await page.goto(BASE + '/index.html'); await page.waitForTimeout(700);
  const storedStories = () => page.evaluate(id => JSON.parse(localStorage.getItem('myLibrary')).find(b => b.id === id).stories, ID.Tales);

  await pickView(page, 'series'); await page.waitForTimeout(200);
  const block = page.locator('.series-block', { hasText: 'Verse' }).first();
  await block.locator('.series-chev').click(); await page.waitForTimeout(150);
  const titles = () => block.locator('.order-list .order-title').allInnerTexts();

  await block.locator('.order-pick', { hasText: 'Publication' }).click(); await page.waitForTimeout(150);
  check('Publication order is books only', J(await titles()) === J(['One', 'Two', 'Three', 'Four']), J(await titles()));

  await block.locator('.order-pick', { hasText: 'Custom' }).click(); await page.waitForTimeout(150);
  check('an unarranged Custom order has no stories, and says they can be added',
    J(await titles()) === J(['One', 'Two', 'Three', 'Four']) && /2 stories from anthologies are not in this order/.test(await block.locator('.order-hint').innerText()),
    await block.locator('.order-hint').innerText());

  await block.locator('.order-arrange').click(); await page.waitForTimeout(150);
  const cards = () => page.locator('#orderList .sed-title').allInnerTexts();
  const spare = () => page.locator('#orderStories .sed-title').allInnerTexts();
  check('the arranger lists the books, and the series\' stories apart to add (not another series\' story)',
    J(await cards()) === J(['One', 'Two', 'Three', 'Four']) && J(await spare()) === J(['Prelude', 'Interlude']), J([await cards(), await spare()]));
  check('…each story says where it is from', /#0\.5 · Story in Tales/.test(await page.locator('#orderStories li').first().innerText()));

  // Mike's example: the first story at #1, the second further down.
  await page.click('#orderStories button[aria-label="Add Prelude to this order"]');
  for (let i = 0; i < 4; i++) await page.locator('#orderList .sed-card', { hasText: 'Prelude' }).getByRole('button', { name: /up/ }).click();
  await page.click('#orderStories button[aria-label="Add Interlude to this order"]');
  check('added stories join the list; the add section empties', J(await cards()) === J(['Prelude', 'One', 'Two', 'Three', 'Four', 'Interlude']) &&
    await page.locator('#orderStories li').count() === 0, J(await cards()));
  // a story can be taken back out, and added again
  await page.click('#orderList button[aria-label="Take Interlude out of this order"]');
  check('× takes a story out of the order', J(await cards()) === J(['Prelude', 'One', 'Two', 'Three', 'Four']) && J(await spare()) === J(['Interlude']));
  await page.click('#orderStories button[aria-label="Add Interlude to this order"]');
  await page.locator('#orderList .sed-card', { hasText: 'Interlude' }).getByRole('button', { name: /up/ }).click();
  await page.locator('#orderList .sed-card', { hasText: 'Interlude' }).getByRole('button', { name: /up/ }).click();
  check('…and books have no ×', await page.locator('#orderList .sed-card', { hasText: 'One' }).locator('.order-drop').count() === 0);
  const recentAt = () => page.evaluate(() => { const b = books.find(x => x.title === 'Tales'); return updatedAtOf('books')(b) === b.id; });
  await page.click('#orderModal button:has-text("Save")'); await page.waitForTimeout(250);

  check('the order shows books and stories in their places',
    J(await titles()) === J(['Prelude', 'One', 'Two', 'Interlude', 'Three', 'Four']), J(await titles()));
  check('a story row says it is a story in its anthology', /Story in Tales/.test(await block.locator('.order-row.is-story').first().innerText()));
  check('the next to read skips read books and read stories', await block.locator('.order-row.is-next .order-title').innerText() === 'Two');
  const st = await storedStories();
  check('a story\'s place is kept on the story; the unadded one has none',
    st[0].customOrders?.Custom === 1 && st[1].customOrders?.Custom === 4 && !('customOrders' in st[2]) && !('chronoOrder' in st[0]), J(st));
  check('arranging does not move the anthology up "Recently updated"', await recentAt());
  await block.locator('.order-row.is-story .order-title', { hasText: 'Interlude' }).click(); await page.waitForTimeout(200);
  check('tapping a story opens its anthology', /Tales/.test(await page.locator('#detailBody').innerText()));
  await page.evaluate(() => closeDetail());

  // Editing the anthology keeps places; moving a story to another series drops them.
  await page.evaluate(id => openEditModal(id), ID.Tales);
  await page.fill('#f-stories .story-row:nth-child(1) [data-field="title"]', 'Prelude (revised)');
  await page.fill('#f-stories .story-row:nth-child(2) [data-field="name"]', 'Other');
  await page.click('button[onclick="saveBook()"]'); await page.waitForTimeout(250);
  const st2 = await storedStories();
  check('editing the anthology keeps a story\'s place; a story moved to another series leaves it', st2[0].customOrders?.Custom === 1 && !('customOrders' in st2[1]), J(st2));
  await page.waitForTimeout(200);
  if (!await block.locator('.order-list').count()) { await block.locator('.series-chev').click(); await page.waitForTimeout(150); }
  check('…and the order follows', J(await titles()) === J(['Prelude (revised)', 'One', 'Two', 'Three', 'Four']), J(await titles()));

  // Clear takes stories out too.
  await block.locator('.order-arrange').click(); await page.waitForTimeout(150);
  await page.click('#orderModal button:has-text("Delete order")'); await page.waitForTimeout(250);
  check('Clear takes the stories\' places too', !('customOrders' in (await storedStories())[0]));

  // The model: a place needs a series.
  const m = await page.evaluate(() => normalizeStories([{ title: 'A', customOrder: 3 }, { title: 'B', series: 'S', chronoOrder: '2', customOrder: -1 }]));
  check('a story keeps a place only while it is in a series', J(m) === J([{ title: 'A' }, { title: 'B', series: 'S', chronoOrder: 2 }]), J(m));

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = finish(); await browser.close(); process.exit(failed ? 1 : 0);
})().catch(crash);
