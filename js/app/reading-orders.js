// reading-orders.js — a series' reading orders, in the Series view.
//
// An expanded series (inline on wider screens, the bottom sheet on phones)
// offers four ways to list its books:
//   Series        — the sections by sub-series, as before (series-view.js)
//   Publication   — worked out: by each book's First published year (`year`),
//                   then the series' own order; books with no year come last
//   Chronological — arranged by hand, stored as each book's `chronoOrder`
//   Custom        — arranged by hand, stored as each book's `customOrder`
//
// Why on the books, one number each, and not a list on the series: the
// library has no record for a series (it is a name the books share), and a
// book is in one series only, so its place in that series' order is a field
// of the book like any other. It syncs through the per-field stamps every
// book field has, needs no new file, and an arrangement never made adds
// nothing: old data reads exactly as before. A book moved to another series
// leaves its places behind (modals.js, series-editor.js). A book added after
// the order was arranged goes at the end, in publication order, until
// arranged.
//
// Stories from anthologies can take a place too (Chronological and Custom
// only): a story whose series is this one (core.js storyPlace, so a
// sub-series' stories count) holds its place on the story itself, in the
// anthology's `stories`, as the same two fields. Unlike a book, a story is in
// an order only once it is added to it in the arranger: a series can have
// dozens of stories in anthologies, and they should not all pile on the end of
// an order arranged without them. Saving an order that moves a story stamps
// the anthology's stories quietly (state.js saveQuietly), so arranging does
// not push anthologies up "Recently updated", as it does not push books.
//
// Which order a series is showing is this device's choice (localStorage),
// not synced: it is a way of looking, not data.

const ORDER_MODES = [['series', 'Series'], ['pub', 'Publication'], ['chrono', 'Chronological'], ['custom', 'Custom']];
const ORDER_FIELD = { chrono: 'chronoOrder', custom: 'customOrder' };
const ORDER_NAME = { pub: 'publication order', chrono: 'chronological order', custom: 'custom order' };
const ORDER_PREF = 'readingOrders';

function readOrderPrefs() {
  try { const v = JSON.parse(localStorage.getItem(ORDER_PREF)); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}
function orderModeOf(key) {
  const m = readOrderPrefs()[key];
  return ORDER_MODES.some(([v]) => v === m) ? m : 'series';
}
function setOrderMode(key, mode) {
  const p = readOrderPrefs();
  if (mode === 'series') delete p[key]; else p[key] = mode;
  try { localStorage.setItem(ORDER_PREF, JSON.stringify(p)); } catch { /* quota: the choice just isn't remembered */ }
}

// Every book of a series, fresh from the library (not a cached entry's).
const seriesBooksOf = key => (seriesMembersByKey().get(key) || []).slice();

// "c. 1996", "1996-10-01" or "1996": the year to sort on, or null.
function pubYear(b) {
  const m = String(b.year || '').match(/\d{3,4}/);
  return m ? Number(m[0]) : null;
}

// The series view's own order, flattened: sub-series in the order their
// sections show (by the lowest series number, then name; books in none
// last), each by its sub-series number, then series number, then title.
function seriesOrderOf(list) {
  const num = (b, f) => { const n = seriesNumbers(splitSeries(b[f]).number); return n.length ? Math.min(...n) : Infinity; };
  const groups = new Map();
  for (const b of list) {
    const k = seriesKey(splitSeries(b.subseries).name);
    if (!groups.has(k)) groups.set(k, { k, name: splitSeries(b.subseries).name, books: [] });
    groups.get(k).books.push(b);
  }
  const gs = [...groups.values()];
  gs.forEach(g => {
    g.books.sort((a, b) => num(a, 'subseries') - num(b, 'subseries') || num(a, 'series') - num(b, 'series') || titleSortKey(a.title).localeCompare(titleSortKey(b.title)));
    g.order = Math.min(...g.books.map(b => num(b, 'series')));
  });
  gs.sort((a, b) => (!a.k) - (!b.k) || a.order - b.order || a.name.localeCompare(b.name));
  return gs.flatMap(g => g.books);
}

function publicationOrder(list) {
  const base = seriesOrderOf(list);
  const at = new Map(base.map((b, i) => [b.id, i]));
  const dated = base.filter(b => pubYear(b) !== null).sort((a, b) => pubYear(a) - pubYear(b) || at.get(a.id) - at.get(b.id));
  return [...dated, ...base.filter(b => pubYear(b) === null)];
}

// An entry of an order: a book, or a story of an anthology.
//   { id, book }                      — a book of the series; id = its id
//   { id, book, story, i, number }    — story i of anthology `book`; id "s:<book id>:<i>"
const bookItem = b => ({ id: b.id, book: b });
const storyItemId = (b, i) => `s:${b.id}:${i}`;
// The stories of a series in anthologies, in series order (core.js storiesOfSeries).
const seriesStoryItems = key => storiesOfSeries(key).map(h => {
  const i = h.book.stories.indexOf(h.story);
  return { id: storyItemId(h.book, i), book: h.book, story: h.story, i, number: h.number };
});
const itemPlace = (it, f) => (it.story ? it.story[f] : it.book[f]) > 0 ? Number(it.story ? it.story[f] : it.book[f]) : 0;
const itemDone = it => it.story ? !!it.story.read : it.book.status === 'read' || it.book.status === 'not-interested';
// Books, and stories, a series has to put in an order.
const orderCount = key => seriesBooksOf(key).length + storiesOfSeries(key).length;

// -> { items, placed, extra }: the books and stories with a place, by their
// places, then the books with none in publication order. placed = how many
// had a place; extra = the series' stories not in this order.
function arrangedOrder(key, mode) {
  const f = ORDER_FIELD[mode];
  const pub = publicationOrder(seriesBooksOf(key)).map(bookItem);
  const stories = seriesStoryItems(key);
  const all = [...pub, ...stories];
  const at = new Map(all.map((it, i) => [it.id, i]));
  const placed = all.filter(it => itemPlace(it, f)).sort((a, b) => itemPlace(a, f) - itemPlace(b, f) || at.get(a.id) - at.get(b.id));
  return { items: [...placed, ...pub.filter(it => !itemPlace(it, f))], placed: placed.length, extra: stories.filter(it => !itemPlace(it, f)) };
}

function orderedItems(key, mode) {
  return mode === 'pub' ? { items: publicationOrder(seriesBooksOf(key)).map(bookItem), placed: 0, extra: [] } : arrangedOrder(key, mode);
}
// The books alone, in that order (the edit form's Save & next).
function orderedBooks(key, mode) {
  const o = orderedItems(key, mode);
  return { books: o.items.filter(it => !it.story).map(it => it.book), placed: o.placed };
}

// ─── in the series view ───────────────────────────────────────────────
// The picker: shown once a series has two books to put in an order.
function orderBarHtml(key) {
  if (orderCount(key) < 2) return '';
  const mode = orderModeOf(key);
  return `<div class="order-bar" role="group" aria-label="Reading order">
      <span class="order-bar-label">Order</span>
      ${ORDER_MODES.map(([v, l]) => `<button type="button" class="order-pick${v === mode ? ' on' : ''}" data-order-mode="${esc(key)}" data-mode="${v}" aria-pressed="${v === mode}">${l}</button>`).join('')}
    </div>`;
}

// What the series' place line says for a book: its sub-series and number, or
// its number in the series.
function orderPlace(b) {
  if (b.subseries) return seriesText(b.subseries) + (b.subsubseries ? ` · ${seriesText(b.subsubseries)}` : '');
  const n = splitSeries(b.series).number;
  return n ? `#${n}` : '';
}

// A story's line under its title: where it is, and which anthology holds it.
function storyOrderMeta(it) {
  return [it.number ? `#${it.number}` : '', `Story in ${it.book.title || 'Untitled'}`].filter(Boolean).join(' · ');
}

// The books (and stories) in the chosen order, numbered, with the first one
// still to read marked. -> '' in Series mode (series-view.js draws its sections).
function orderListHtml(key) {
  const mode = orderModeOf(key);
  if (mode === 'series' || orderCount(key) < 2) return '';
  const { items: list, placed, extra } = orderedItems(key, mode);
  const next = list.find(it => !itemDone(it));
  const f = ORDER_FIELD[mode];
  let hint = '';
  if (mode === 'pub') {
    const undated = list.filter(it => pubYear(it.book) === null).length;
    hint = undated === list.length
      ? 'No book here has a First published year yet, so this follows the series numbers. Add the year when you edit a book.'
      : undated ? `${undated} book${undated === 1 ? ' has' : 's have'} no First published year, so ${undated === 1 ? 'it comes' : 'they come'} last.` : '';
  } else if (!placed) {
    hint = `Not arranged yet, so this is publication order. Use Arrange to set the ${ORDER_NAME[mode]}.`;
  } else {
    const n = list.filter(it => !itemPlace(it, f)).length;
    if (n) hint = `${n} book${n === 1 ? ' was' : 's were'} added after you arranged this, so ${n === 1 ? 'it is' : 'they are'} at the end.`;
  }
  if (mode !== 'pub' && extra.length) {
    const s = `${extra.length} stor${extra.length === 1 ? 'y' : 'ies'} from anthologies ${extra.length === 1 ? 'is' : 'are'} not in this order. Arrange to add ${extra.length === 1 ? 'it' : 'them'}.`;
    hint = hint ? `${hint} ${s}` : s;
  }
  const rows = list.map((it, i) => {
    const b = it.book, done = it.story ? !!it.story.read : b.status === 'read';
    const meta = it.story ? [storyOrderMeta(it), it.story.read ? 'Read' : ''].filter(Boolean).join(' · ')
      : [orderPlace(b), mode === 'pub' && b.year ? b.year : '', statusLabel('books', b.status)].filter(Boolean).join(' · ');
    return `<li class="order-row${it === next ? ' is-next' : ''}${done ? ' is-read' : ''}${it.story ? ' is-story' : ''}">
        <span class="order-n">${i + 1}</span>
        <button type="button" class="order-title" data-detail="books:${b.id}">${esc((it.story ? it.story.title : b.title) || 'Untitled')}</button>
        <span class="order-meta">${esc(meta)}${it === next ? ' <span class="order-next">Next</span>' : ''}</span>
      </li>`;
  }).join('');
  return `<div class="order-view" data-order-of="${esc(key)}">
      ${hint ? `<p class="order-hint">${esc(hint)}</p>` : ''}
      <ol class="order-list" aria-label="${esc(ORDER_NAME[mode])}">${rows}</ol>
      ${mode === 'pub' ? '' : `<button type="button" class="btn order-arrange" data-order-arrange="${esc(key)}" data-mode="${mode}">Arrange ${ORDER_NAME[mode]}</button>`}
    </div>`;
}

// Repaint whichever view shows the series: the list, and the phone sheet.
function repaintSeriesOrder(key) {
  render();
  if (_sheetKey === key) refreshSeriesSheet();
}

// ─── arranging ────────────────────────────────────────────────────────
// _ord = { key, mode, name, rows: [id…] } — ids of books (numbers) and of
// stories ("s:<book id>:<i>") in the order being arranged.
let _ord = null;

function openOrderArranger(key, mode) {
  if (!ORDER_FIELD[mode]) return;
  if (orderCount(key) < 2) return;
  const list = seriesBooksOf(key);
  const name = seriesSpellings().get(key) || splitSeries(list[0]?.series).name || storySeriesName(key);
  const { items, placed } = arrangedOrder(key, mode);
  _ord = { key, mode, name, rows: items.map(it => it.id), placed, start: JSON.stringify(items.map(it => it.id)) };
  const title = mode === 'chrono' ? 'Chronological order' : 'Custom order';
  document.getElementById('orderBody').innerHTML = `
    <div class="modal-title" id="orderTitle">${title}: ${esc(name)}</div>
    <p class="hint">Drag a book by its handle, use ↑ ↓ (⇈ ⇊ for the top and bottom), or tap its number and type a new one, to put it in its place. Only Save keeps it, and it is saved with your library, so every device gets it.</p>
    <ol class="sed-list" id="orderList"></ol>
    <div id="orderStories"></div>
    <div class="detail-actions order-actions">
      <button type="button" class="btn" onclick="ordFromPublication()">Start from publication order</button>
      ${placed ? `<button type="button" class="btn btn-danger" onclick="ordClear()">Clear</button>` : ''}
      <span class="detail-spacer"></span>
      <button type="button" class="btn" onclick="leaveOrderArranger()">Cancel</button>
      <button type="button" class="btn btn-primary" onclick="saveOrderArranger()">Save</button>
    </div>`;
  ordPaint();
  document.getElementById('orderModal').classList.add('open');
  document.querySelector('#orderList .sed-moves button:not([disabled])')?.focus();
}

// Only Save saves. Leaving any other way (Cancel, Escape, a tap outside)
// with the order changed asks first, so a stray tap does not lose the work.
function leaveOrderArranger() {
  if (_ord && JSON.stringify(_ord.rows) !== _ord.start && !confirm('Leave without saving? Your changes to this order will be lost.')) return;
  closeOrderArranger();
}

function closeOrderArranger() {
  _ord = null;
  document.getElementById('orderModal')?.classList.remove('open');
}

// The series' name as its stories spell it, for a series only stories are in.
function storySeriesName(key) {
  const h = storiesOfSeries(key)[0];
  return h ? splitSeries(h.story.series).name : '';
}

// Every book and story the arranger can place, by id.
function ordItems() {
  return new Map([...seriesBooksOf(_ord.key).map(bookItem), ...seriesStoryItems(_ord.key)].map(it => [it.id, it]));
}

function ordPaint() {
  if (!_ord) return;
  const byId = ordItems();
  _ord.rows = _ord.rows.filter(id => byId.has(id));
  const n = _ord.rows.length;
  document.getElementById('orderList').innerHTML = _ord.rows.map((id, i) => {
    const it = byId.get(id), b = it.book;
    const title = (it.story ? it.story.title : b.title) || 'Untitled';
    const meta = it.story ? storyOrderMeta(it) : [orderPlace(b), b.year].filter(Boolean).join(' · ');
    return `<li class="sed-card${it.story ? ' is-story' : ''}" data-id="${esc(String(id))}">
      <button type="button" class="sed-handle" aria-label="Drag to reorder" title="Drag to reorder">⠿</button>
      <button type="button" class="sed-num order-num" onclick="ordEditPlace(${i})" aria-label="Place ${i + 1}: ${esc(title)}. Type a new place" title="Type a new place">${i + 1}</button>
      <div class="sed-main">
        <div class="sed-title">${esc(title)}</div>
        ${meta ? `<div class="order-meta">${esc(meta)}</div>` : ''}
      </div>
      <div class="sed-moves">
        <button type="button" class="btn btn-sm" onclick="ordMove(${i}, -1)" ${i === 0 ? 'disabled' : ''} aria-label="Move ${esc(title)} up">↑</button>
        <button type="button" class="btn btn-sm" onclick="ordMove(${i}, 1)" ${i === n - 1 ? 'disabled' : ''} aria-label="Move ${esc(title)} down">↓</button>
      </div>
      <div class="sed-moves order-ends">
        <button type="button" class="btn btn-sm" onclick="ordMoveTo(${i}, 0)" ${i === 0 ? 'disabled' : ''} aria-label="Move ${esc(title)} to the top" title="Move to the top">⇈</button>
        <button type="button" class="btn btn-sm" onclick="ordMoveTo(${i}, ${n - 1})" ${i === n - 1 ? 'disabled' : ''} aria-label="Move ${esc(title)} to the bottom" title="Move to the bottom">⇊</button>
      </div>
      ${it.story ? `<button type="button" class="btn btn-sm order-drop" onclick="ordDropStory(${i})" aria-label="Take ${esc(title)} out of this order" title="Take out of this order">&times;</button>` : ''}
    </li>`;
  }).join('');
  // The series' stories not in the order yet, each with its ＋.
  const out = [...byId.values()].filter(it => it.story && !_ord.rows.includes(it.id));
  document.getElementById('orderStories').innerHTML = out.length ? `
    <div class="order-stories-head">Stories in anthologies, not in this order</div>
    <ul class="order-stories">${out.map(it => `<li data-story-id="${esc(it.id)}">
        <div class="sed-main"><div class="sed-title">${esc(it.story.title)}</div><div class="order-meta">${esc(storyOrderMeta(it))}</div></div>
        <button type="button" class="btn btn-sm" onclick="ordAddStory('${esc(it.id)}')" aria-label="Add ${esc(it.story.title)} to this order">＋ Add</button>
      </li>`).join('')}</ul>` : '';
}

// A story joins the order at its end, to be moved into its place.
function ordAddStory(id) {
  if (!_ord || _ord.rows.includes(id)) return;
  _ord.rows.push(id);
  ordPaint();
  const card = document.querySelector(`#orderList .sed-card:last-child`);
  card?.scrollIntoView({ block: 'nearest' });
  card?.querySelector('.sed-moves button:not([disabled])')?.focus();
}

function ordDropStory(i) {
  if (!_ord || typeof _ord.rows[i] !== 'string') return;
  _ord.rows.splice(i, 1);
  ordPaint();
}

function ordMove(i, by) {
  const j = i + by, rows = _ord?.rows;
  if (!rows || j < 0 || j >= rows.length) return;
  [rows[i], rows[j]] = [rows[j], rows[i]];
  ordPaint();
  // Keep the button under the finger: follow the book, or the other arrow at an end.
  const card = document.querySelector(`#orderList .sed-card:nth-child(${j + 1})`);
  const btn = card?.querySelector(`.sed-moves button:nth-child(${by < 0 ? 1 : 2})`);
  (btn && !btn.disabled ? btn : card?.querySelector('.sed-moves button:not([disabled])'))?.focus();
}

// Row i straight to place j (0-based): the top and bottom buttons, and a
// place typed over a row's number. Focus stays with the row that moved.
function ordMoveTo(i, j, focusPlace) {
  const rows = _ord?.rows;
  if (!rows || i < 0 || i >= rows.length) return;
  j = Math.min(Math.max(j, 0), rows.length - 1);
  rows.splice(j, 0, ...rows.splice(i, 1));
  ordPaint();
  const card = document.querySelector(`#orderList .sed-card:nth-child(${j + 1})`);
  card?.scrollIntoView({ block: 'nearest' });
  (focusPlace ? card?.querySelector('.order-num') : card?.querySelector('.order-ends button:not([disabled])'))?.focus();
}

// A row's number turns into a box to type its new place in: Enter (or
// leaving the box) moves the row there, Escape leaves it where it was. A
// place past either end means that end; anything not a number, no move.
function ordEditPlace(i) {
  const num = document.querySelector(`#orderList .sed-card:nth-child(${i + 1}) .order-num`);
  if (!_ord || !num) return;
  const n = _ord.rows.length;
  const box = document.createElement('input');
  Object.assign(box, { type: 'text', inputMode: 'numeric', value: String(i + 1), className: 'plain order-num-input', autocomplete: 'off' });
  box.setAttribute('enterkeyhint', 'done');
  box.setAttribute('aria-label', `New place for row ${i + 1}, 1 to ${n}`);
  let done = false;
  const finish = move => {
    if (done || !_ord) return;
    done = true;
    const to = parseInt(box.value, 10);
    if (move && Number.isFinite(to) && to - 1 !== i) return ordMoveTo(i, to - 1, true);
    ordPaint();
    document.querySelector(`#orderList .sed-card:nth-child(${i + 1}) .order-num`)?.focus();
  };
  box.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  box.addEventListener('blur', () => finish(true));
  num.replaceWith(box);
  box.focus();
  box.select();
}

// Books in publication order, then the stories already in the order, in
// series order, to be moved where they go.
function ordFromPublication() {
  if (!_ord) return;
  const stories = new Set(_ord.rows.filter(id => typeof id === 'string'));
  _ord.rows = [...publicationOrder(seriesBooksOf(_ord.key)).map(b => b.id),
    ...seriesStoryItems(_ord.key).filter(it => stories.has(it.id)).map(it => it.id)];
  ordPaint();
}

// Writes a place for every book of the series and every story in the order
// (1, 2, 3…), and none for the rest, or for all when clearing; only records
// whose places changed are saved, so only they sync.
// -> { changed, hosts: ids of anthologies whose stories changed }
function writeOrder(places) {
  const { key, mode } = _ord;
  const f = ORDER_FIELD[mode];
  let changed = 0;
  const hosts = [];
  for (let i = 0; i < books.length; i++) {
    const b = books[i];
    const next = {};
    if (seriesKey(splitSeries(b.series).name) === key) {
      const want = places.get(b.id) || null;
      if ((b[f] || null) !== want) next[f] = want;
    }
    if ((b.stories || []).length) {
      let moved = false;
      const stories = b.stories.map((st, j) => {
        if (storyPlace(st)?.top !== key) return st;
        const want = places.get(storyItemId(b, j)) || null;
        if ((st[f] || null) === want) return st;
        moved = true;
        const { [f]: _, ...rest } = st;
        return want ? { ...rest, [f]: want } : rest;
      });
      if (moved) { next.stories = stories; hosts.push(b.id); }
    }
    if (!Object.keys(next).length) continue;
    books[i] = normalizeBook({ ...b, ...next });
    changed++;
  }
  return { changed, hosts };
}

function saveOrderArranger() {
  if (!_ord) return;
  const { key, mode, name } = _ord;
  const { changed, hosts } = writeOrder(new Map(_ord.rows.map((id, i) => [id, i + 1])));
  closeOrderArranger();
  if (changed) saveQuietly(hosts, 'stories');
  setOrderMode(key, mode);
  repaintSeriesOrder(key);
  flashBanner(changed ? `Saved the ${ORDER_NAME[mode]} of ${name}.` : 'Nothing changed.');
}

function ordClear() {
  if (!_ord) return;
  const { key, mode, name } = _ord;
  if (!confirm(`Clear the ${ORDER_NAME[mode]} of ${name}? It goes back to publication order.`)) return;
  const { changed, hosts } = writeOrder(new Map());
  closeOrderArranger();
  if (changed) saveQuietly(hosts, 'stories');
  repaintSeriesOrder(key);
  flashBanner(`Cleared the ${ORDER_NAME[mode]} of ${name}.`);
}

function handleOrderBackdrop(e) {
  if (e.target === document.getElementById('orderModal')) leaveOrderArranger();
}

dragList('#orderList .sed-handle', () => !!_ord, ids => { _ord.rows = ids; ordPaint(); });

// ─── events ───────────────────────────────────────────────────────────
document.addEventListener('click', e => {
  const pick = e.target.closest?.('[data-order-mode]');
  if (pick) {
    const key = pick.dataset.orderMode;
    setOrderMode(key, pick.dataset.mode);
    repaintSeriesOrder(key);
    document.querySelector(`[data-order-mode="${CSS.escape(key)}"][data-mode="${pick.dataset.mode}"]`)?.focus();
    return;
  }
  const arr = e.target.closest?.('[data-order-arrange]');
  if (arr) openOrderArranger(arr.dataset.orderArrange, arr.dataset.mode);
});

// Escape closes the arranger first: it sits over the phone sheet.
window.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !document.getElementById('orderModal')?.classList.contains('open')) return;
  if (e.target.classList?.contains('order-num-input')) return; // the place box's own Escape: undo the edit, keep the arranger
  e.stopImmediatePropagation();
  leaveOrderArranger();
}, true);
