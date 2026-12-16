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

// -> { books, placed }: the arranged books by their places, then the rest
// in publication order. placed = how many had a place.
function arrangedOrder(list, mode) {
  const f = ORDER_FIELD[mode];
  const pub = publicationOrder(list);
  const at = new Map(pub.map((b, i) => [b.id, i]));
  const placed = pub.filter(b => b[f] > 0).sort((a, b) => a[f] - b[f] || at.get(a.id) - at.get(b.id));
  return { books: [...placed, ...pub.filter(b => !(b[f] > 0))], placed: placed.length };
}

function orderedBooks(key, mode) {
  const list = seriesBooksOf(key);
  return mode === 'pub' ? { books: publicationOrder(list), placed: 0 } : arrangedOrder(list, mode);
}

// ─── in the series view ───────────────────────────────────────────────
// The picker: shown once a series has two books to put in an order.
function orderBarHtml(key) {
  if (seriesBooksOf(key).length < 2) return '';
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

// The books in the chosen order, numbered, with the first one still to
// read marked. -> '' in Series mode (series-view.js draws its sections).
function orderListHtml(key) {
  const mode = orderModeOf(key);
  if (mode === 'series' || seriesBooksOf(key).length < 2) return '';
  const { books: list, placed } = orderedBooks(key, mode);
  const next = list.find(b => b.status !== 'read' && b.status !== 'not-interested');
  let hint = '';
  if (mode === 'pub') {
    const undated = list.filter(b => pubYear(b) === null).length;
    hint = undated === list.length
      ? 'No book here has a First published year yet, so this follows the series numbers. Add the year when you edit a book.'
      : undated ? `${undated} book${undated === 1 ? ' has' : 's have'} no First published year, so ${undated === 1 ? 'it comes' : 'they come'} last.` : '';
  } else if (!placed) {
    hint = `Not arranged yet, so this is publication order. Use Arrange to set the ${ORDER_NAME[mode]}.`;
  } else if (placed < list.length) {
    const n = list.length - placed;
    hint = `${n} book${n === 1 ? ' was' : 's were'} added after you arranged this, so ${n === 1 ? 'it is' : 'they are'} at the end.`;
  }
  const rows = list.map((b, i) => {
    const meta = [orderPlace(b), mode === 'pub' && b.year ? b.year : '', statusLabel('books', b.status)].filter(Boolean).join(' · ');
    return `<li class="order-row${b === next ? ' is-next' : ''}${b.status === 'read' ? ' is-read' : ''}">
        <span class="order-n">${i + 1}</span>
        <button type="button" class="order-title" data-detail="books:${b.id}">${esc(b.title || 'Untitled')}</button>
        <span class="order-meta">${esc(meta)}${b === next ? ' <span class="order-next">Next</span>' : ''}</span>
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
  if (_sheetKey !== key) return;
  // Opening again would take the focus to return to from inside the sheet.
  const back = _sheetReturn, top = document.getElementById('seriesBody').scrollTop;
  openSeriesSheet(key);
  _sheetReturn = back;
  document.getElementById('seriesBody').scrollTop = top;
}

// ─── arranging ────────────────────────────────────────────────────────
// _ord = { key, mode, name, rows: [id…] }
let _ord = null;

function openOrderArranger(key, mode) {
  if (!ORDER_FIELD[mode]) return;
  const list = seriesBooksOf(key);
  if (list.length < 2) return;
  const name = seriesSpellings().get(key) || splitSeries(list[0].series).name;
  const { placed } = arrangedOrder(list, mode);
  _ord = { key, mode, name, rows: arrangedOrder(list, mode).books.map(b => b.id), placed };
  const title = mode === 'chrono' ? 'Chronological order' : 'Custom order';
  document.getElementById('orderBody').innerHTML = `
    <div class="modal-title" id="orderTitle">${title}: ${esc(name)}</div>
    <p class="hint">Drag a book by its handle, or use ↑ ↓, to put it in its place. Saved with your library, so every device gets it.</p>
    <ol class="sed-list" id="orderList"></ol>
    <div class="detail-actions order-actions">
      <button type="button" class="btn" onclick="ordFromPublication()">Start from publication order</button>
      ${placed ? `<button type="button" class="btn btn-danger" onclick="ordClear()">Clear</button>` : ''}
      <span class="detail-spacer"></span>
      <button type="button" class="btn" onclick="closeOrderArranger()">Cancel</button>
      <button type="button" class="btn btn-primary" onclick="saveOrderArranger()">Save</button>
    </div>`;
  ordPaint();
  document.getElementById('orderModal').classList.add('open');
  document.querySelector('#orderList .sed-moves button:not([disabled])')?.focus();
}

function closeOrderArranger() {
  _ord = null;
  document.getElementById('orderModal')?.classList.remove('open');
}

function ordPaint() {
  if (!_ord) return;
  const byId = new Map(seriesBooksOf(_ord.key).map(b => [b.id, b]));
  _ord.rows = _ord.rows.filter(id => byId.has(id));
  const n = _ord.rows.length;
  document.getElementById('orderList').innerHTML = _ord.rows.map((id, i) => {
    const b = byId.get(id);
    const meta = [orderPlace(b), b.year].filter(Boolean).join(' · ');
    return `<li class="sed-card" data-id="${id}">
      <button type="button" class="sed-handle" aria-label="Drag to reorder" title="Drag to reorder">⠿</button>
      <span class="sed-num">${i + 1}</span>
      <div class="sed-main">
        <div class="sed-title">${esc(b.title || 'Untitled')}</div>
        ${meta ? `<div class="order-meta">${esc(meta)}</div>` : ''}
      </div>
      <div class="sed-moves">
        <button type="button" class="btn btn-sm" onclick="ordMove(${i}, -1)" ${i === 0 ? 'disabled' : ''} aria-label="Move ${esc(b.title)} up">↑</button>
        <button type="button" class="btn btn-sm" onclick="ordMove(${i}, 1)" ${i === n - 1 ? 'disabled' : ''} aria-label="Move ${esc(b.title)} down">↓</button>
      </div>
    </li>`;
  }).join('');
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

function ordFromPublication() {
  if (!_ord) return;
  _ord.rows = publicationOrder(seriesBooksOf(_ord.key)).map(b => b.id);
  ordPaint();
}

// Writes a place for every book of the series (1, 2, 3…), or none when
// clearing; only books whose place changed are saved, so only they sync.
function writeOrder(places) {
  const { key, mode } = _ord;
  const f = ORDER_FIELD[mode];
  let changed = 0;
  for (let i = 0; i < books.length; i++) {
    const b = books[i];
    if (seriesKey(splitSeries(b.series).name) !== key) continue;
    const want = places.get(b.id) || null;
    if ((b[f] || null) === want) continue;
    books[i] = normalizeBook({ ...b, [f]: want });
    changed++;
  }
  return changed;
}

function saveOrderArranger() {
  if (!_ord) return;
  const { key, mode, name } = _ord;
  const changed = writeOrder(new Map(_ord.rows.map((id, i) => [id, i + 1])));
  closeOrderArranger();
  if (changed) save();
  setOrderMode(key, mode);
  repaintSeriesOrder(key);
  flashBanner(changed ? `Saved the ${ORDER_NAME[mode]} of ${name}.` : 'Nothing changed.');
}

function ordClear() {
  if (!_ord) return;
  const { key, mode, name } = _ord;
  if (!confirm(`Clear the ${ORDER_NAME[mode]} of ${name}? It goes back to publication order.`)) return;
  const changed = writeOrder(new Map());
  closeOrderArranger();
  if (changed) save();
  repaintSeriesOrder(key);
  flashBanner(`Cleared the ${ORDER_NAME[mode]} of ${name}.`);
}

function handleOrderBackdrop(e) {
  if (e.target === document.getElementById('orderModal')) closeOrderArranger();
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
  e.stopImmediatePropagation();
  closeOrderArranger();
}, true);
