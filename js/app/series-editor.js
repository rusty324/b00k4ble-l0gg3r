// series-editor.js — series and sub-series for Books, Movies & TV and Games.
//
// Every record can sit in a series, and within it a sub-series: two
// "Name #N" strings, `series` and `subseries` (core.js seriesLine,
// splitSeries). This file has the add/edit forms' two fields and the series
// editor: a sheet listing a series's titles as cards, in order, to drag (or
// move with ↑ ↓) into place, give each a sub-series, and renumber the lot.
//
// It opens from the selection bar ("Series…", with whatever is selected),
// and from the series line on a detail sheet (that title's whole series).
// Saving writes every changed record at once, so a sync is one write.

const SERIES_SAVE = { books: () => save(), media: () => saveMedia(), games: () => saveGames() };
const SERIES_NORMALIZE = { books: normalizeBook, media: normalizeMediaItem, games: normalizeVideoGame };
const SERIES_NOUN = { books: ['book', 'books'], media: ['title', 'titles'], games: ['game', 'games'] };
const seriesNoun = (kind, n) => SERIES_NOUN[kind][n === 1 ? 0 : 1];

// ─── the add/edit forms ───────────────────────────────────────────────
// Prefix p: 'f' (books — whose series name and number fields predate this
// and are filled by ui-chrome.js setSeriesFields), 'm', 'g'.
function fillSeriesForm(p, kind, rec) {
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  if (p !== 'f') {
    const s = splitSeries(rec?.series);
    set(`${p}-series`, s.name); set(`${p}-seriesIndex`, s.number);
    fillDatalist(`${p}-dl-series`, [...seriesSpellingsOf(kind).values()]);
  }
  const sub = splitSeries(rec?.subseries);
  set(`${p}-subseries`, sub.name); set(`${p}-subseriesIndex`, sub.number);
  fillDatalist(`${p}-dl-subseries`, [...seriesSpellingsOf(kind).values()]);
  const sub3 = splitSeries(rec?.subsubseries);
  set(`${p}-subsubseries`, sub3.name); set(`${p}-subsubseriesIndex`, sub3.number);
  fillDatalist(`${p}-dl-subsubseries`, [...seriesSpellingsOf(kind).values()]);
  addSeriesMoves(p);
}

// ↑ ↓ on each level's row, to re-arrange the three: they swap what is typed
// (name and number), since the level is the row's position. Added here so the
// three forms share one piece of markup.
const SERIES_LEVELS = ['series', 'subseries', 'subsubseries'];
function addSeriesMoves(p) {
  SERIES_LEVELS.forEach((lvl, i) => {
    const row = document.getElementById(`${p}-${lvl}Index`)?.parentElement;
    if (!row || row.querySelector('.series-moves')) return;
    row.insertAdjacentHTML('beforeend', `<span class="series-moves">
      <button type="button" class="btn btn-sm" data-series-move="${p}:${i}:-1" aria-label="Move ${lvl} up">↑</button>
      <button type="button" class="btn btn-sm" data-series-move="${p}:${i}:1" aria-label="Move ${lvl} down">↓</button></span>`);
  });
  paintSeriesMoves(p);
}
// The first level has nothing above it, the last nothing below.
function paintSeriesMoves(p) {
  document.querySelectorAll(`[data-series-move^="${p}:"]`).forEach(b => {
    const [, i, by] = b.dataset.seriesMove.split(':').map(Number);
    b.disabled = i + by < 0 || i + by >= SERIES_LEVELS.length;
  });
}
function swapSeriesLevels(p, i, by) {
  const j = i + by;
  if (j < 0 || j >= SERIES_LEVELS.length) return;
  for (const suffix of ['', 'Index']) {
    const a = document.getElementById(`${p}-${SERIES_LEVELS[i]}${suffix}`), b = document.getElementById(`${p}-${SERIES_LEVELS[j]}${suffix}`);
    if (a && b) [a.value, b.value] = [b.value, a.value];
  }
  const row = document.getElementById(`${p}-${SERIES_LEVELS[j]}Index`)?.parentElement;
  row?.querySelector(`[data-series-move="${p}:${j}:${by}"]`)?.focus();
}
document.addEventListener('click', e => {
  const b = e.target.closest?.('[data-series-move]');
  if (!b) return;
  const [p, i, by] = b.dataset.seriesMove.split(':');
  swapSeriesLevels(p, Number(i), Number(by));
});

function fillDatalist(id, names) {
  const dl = document.getElementById(id);
  if (dl) dl.innerHTML = names.filter(Boolean).sort((a, b) => a.localeCompare(b)).map(n => `<option value="${esc(n)}">`).join('');
}

// The library's spelling of a name, so "expanse" typed joins "The Expanse".
function canonicalSeries(kind, name, excludeId = null) {
  if (!name) return '';
  return seriesSpellingsOf(kind, excludeId).get(textKey(name)) || name;
}

// -> { series, subseries, subsubseries } from the form. A sub-series needs a
// series, and a sub-sub-series a sub-series.
function readSeriesForm(p, kind, excludeId) {
  const val = id => (document.getElementById(id)?.value || '').trim();
  const name = canonicalSeries(kind, val(`${p}-series`), excludeId);
  const series = joinSeries(name, val(`${p}-seriesIndex`));
  const subName = canonicalSeries(kind, val(`${p}-subseries`), excludeId);
  const subseries = series || p === 'f' ? joinSeries(subName, val(`${p}-subseriesIndex`)) : '';
  const subsubseries = subseries ? joinSeries(canonicalSeries(kind, val(`${p}-subsubseries`), excludeId), val(`${p}-subsubseriesIndex`)) : '';
  return { series, subseries, subsubseries };
}

// ─── the editor ───────────────────────────────────────────────────────
// _sed = { kind, rows: [id…] in order, subs: Map(id -> sub-series name),
//          out: Set(ids taken out of the series), sel: Set(ids selected) }
let _sed = null;

const sedRec = id => collectionArray(_sed.kind).find(r => r.id === id);
const seriesKeyOf = r => seriesKey(splitSeries(r.series).name);
// A series's titles in their current order: by number, then title.
function seriesOrder(recs) {
  const first = (r, f) => { const n = seriesNumbers(splitSeries(r[f]).number); return n.length ? Math.min(...n) : Infinity; };
  return [...recs].sort((a, b) => first(a, 'series') - first(b, 'series') ||
    first(a, 'subseries') - first(b, 'subseries') || titleSortKey(a.title).localeCompare(titleSortKey(b.title)));
}

// ids: the titles to edit. When they share one series (or one of them is
// in one and the rest in none), the rest of that series comes too, so the
// whole order can be set.
function openSeriesEditor(kind, ids) {
  const arr = collectionArray(kind);
  const picked = ids.map(id => arr.find(r => r.id === id)).filter(Boolean);
  if (!picked.length) return;
  const keys = [...new Set(picked.map(seriesKeyOf).filter(Boolean))];
  const members = keys.length === 1 ? seriesOrder(arr.filter(r => seriesKeyOf(r) === keys[0])) : [];
  const rows = [...members.map(r => r.id), ...picked.map(r => r.id).filter(id => !members.some(m => m.id === id))];
  _sed = { kind, rows, subs: new Map(rows.map(id => [id, splitSeries(arr.find(r => r.id === id).subseries).name])),
           out: new Set(), sel: new Set(picked.map(r => r.id)), mixed: keys.length > 1 };
  const spell = seriesSpellingsOf(kind);
  const name = keys.length === 1 ? spell.get(keys[0]) || splitSeries(members[0].series).name : '';
  const numbered = members.some(r => splitSeries(r.series).number) || !members.length;
  document.getElementById('seriesEdBody').innerHTML = `
    <div class="modal-title" id="seriesEdTitle">Series</div>
    ${_sed.mixed ? `<p class="hint">These are in ${keys.length} different series; saving puts them all in one.</p>` : ''}
    <label for="sedName">Series</label>
    <input type="text" class="plain" id="sedName" list="sedSeriesList" placeholder="Series name" autocomplete="off" value="${esc(name)}"
           oninput="sedOfferRest()">
    <datalist id="sedSeriesList">${[...spell.values()].sort().map(n => `<option value="${esc(n)}">`).join('')}</datalist>
    <datalist id="sedSubList">${[...seriesSpellingsOf(kind).values()].sort().map(n => `<option value="${esc(n)}">`).join('')}</datalist>
    <div id="sedRest"></div>
    <label class="bulk-check"><input type="checkbox" id="sedNumber"${numbered ? ' checked' : ''} onchange="sedRenumber()">
      Number them in this order</label>
    <p class="hint">Drag a card by its handle, or use ↑ ↓, to set the order. A sub-series is numbered in the same order, on its own.</p>
    <ol class="sed-list" id="sedList"></ol>
    <div class="detail-actions">
      <button type="button" class="btn btn-danger" onclick="sedRemoveAll()">Remove from series</button>
      <span class="detail-spacer"></span>
      <button type="button" class="btn" onclick="closeSeriesEditor()">Cancel</button>
      <button type="button" class="btn btn-primary" onclick="saveSeriesEditor()">Save</button></div>`;
  sedPaint();
  sedOfferRest();
  document.getElementById('seriesEdModal').classList.add('open');
}

function closeSeriesEditor() {
  _sed = null;
  document.getElementById('seriesEdModal')?.classList.remove('open');
}

// The numbers each row will get: its place in the list, and its place among
// the rows sharing its sub-series.
function sedNumbers() {
  const subCount = new Map();
  return _sed.rows.map((id, i) => {
    const sub = (_sed.subs.get(id) || '').trim();
    const k = textKey(sub);
    const n = sub ? (subCount.get(k) || 0) + 1 : 0;
    if (sub) subCount.set(k, n);
    return { id, series: i + 1, sub, subNumber: n };
  });
}

function sedPaint() {
  if (!_sed) return;
  // Repainting replaces the inputs: keep the one being typed in focused.
  const focused = document.activeElement?.dataset?.subFor;
  const numbered = document.getElementById('sedNumber')?.checked;
  const list = document.getElementById('sedList');
  const nums = sedNumbers();
  list.innerHTML = nums.map(({ id, series, sub, subNumber }, i) => {
    const r = sedRec(id);
    const now = splitSeries(r.series).number, subNow = splitSeries(r.subseries).number;
    const tag = numbered ? `#${series}` : (now ? `#${now}` : '–');
    const subTag = sub ? (numbered ? `#${subNumber}` : subNow ? `#${subNow}` : '') : '';
    return `<li class="sed-card${_sed.sel.has(id) ? ' sed-picked' : ''}" data-id="${id}">
      <button type="button" class="sed-handle" aria-label="Drag to reorder" title="Drag to reorder">⠿</button>
      <span class="sed-num">${esc(tag)}</span>
      <div class="sed-main">
        <div class="sed-title">${esc(r.title || 'Untitled')}</div>
        <div class="sed-sub">
          <input type="text" class="plain" list="sedSubList" placeholder="Sub-series" value="${esc(sub)}" aria-label="Sub-series of ${esc(r.title)}"
                 data-sub-for="${id}" oninput="sedSetSub(${id}, this.value)">
          <span class="sed-subnum">${esc(subTag)}</span>
        </div>
      </div>
      <div class="sed-moves">
        <button type="button" class="btn btn-sm" onclick="sedMove(${i}, -1)" ${i === 0 ? 'disabled' : ''} aria-label="Move up">↑</button>
        <button type="button" class="btn btn-sm" onclick="sedMove(${i}, 1)" ${i === nums.length - 1 ? 'disabled' : ''} aria-label="Move down">↓</button>
        <button type="button" class="btn btn-sm" onclick="sedDrop(${id})" aria-label="Take ${esc(r.title)} out of the series" title="Take out of the series">✕</button>
      </div>
    </li>`;
  }).join('') || `<li class="muted sed-empty">Nothing left in the list. Save takes ${_sed.out.size === 1 ? 'it' : 'them'} out of the series.</li>`;
  if (focused) document.querySelector(`#sedList [data-sub-for="${focused}"]`)?.focus();
}

// Typing a sub-series renumbers in place: repainting would replace the
// inputs under the user's finger (and swallow a tap on the next one).
function sedSetSub(id, v) { _sed.subs.set(id, v); sedRenumber(); }

function sedRenumber() {
  const numbered = document.getElementById('sedNumber')?.checked;
  const cards = [...document.querySelectorAll('#sedList .sed-card')];
  sedNumbers().forEach(({ id, series, sub, subNumber }, i) => {
    const card = cards[i];
    if (!card || Number(card.dataset.id) !== id) return;
    const r = sedRec(id);
    const now = splitSeries(r.series).number, subNow = splitSeries(r.subseries).number;
    card.querySelector('.sed-num').textContent = numbered ? `#${series}` : (now ? `#${now}` : '–');
    card.querySelector('.sed-subnum').textContent = sub ? (numbered ? `#${subNumber}` : subNow ? `#${subNow}` : '') : '';
  });
}

function sedMove(i, by) {
  const j = i + by;
  if (j < 0 || j >= _sed.rows.length) return;
  const rows = _sed.rows;
  [rows[i], rows[j]] = [rows[j], rows[i]];
  sedPaint();
  document.querySelector(`#sedList .sed-card:nth-child(${j + 1}) .sed-moves button:nth-child(${by < 0 ? 1 : 2})`)?.focus();
}

function sedDrop(id) {
  _sed.rows = _sed.rows.filter(x => x !== id);
  _sed.out.add(id);
  sedPaint();
}

// A name typed that is an existing series whose other titles are not in the
// list yet: offer to bring them in, so the order covers the whole series.
function sedOfferRest() {
  if (!_sed) return;
  const box = document.getElementById('sedRest');
  const k = seriesKey((document.getElementById('sedName')?.value || '').trim());
  const rest = k ? collectionArray(_sed.kind).filter(r => seriesKeyOf(r) === k && !_sed.rows.includes(r.id) && !_sed.out.has(r.id)) : [];
  box.innerHTML = rest.length
    ? `<button type="button" class="btn btn-sm sed-rest" onclick="sedAddRest()">Add the other ${rest.length} ${seriesNoun(_sed.kind, rest.length)} already in it</button>` : '';
}

function sedAddRest() {
  const k = seriesKey(document.getElementById('sedName').value.trim());
  const rest = seriesOrder(collectionArray(_sed.kind).filter(r => seriesKeyOf(r) === k && !_sed.rows.includes(r.id)));
  // Theirs first, in their order; the new ones after, where they can be dragged.
  _sed.rows = [...rest.map(r => r.id), ..._sed.rows];
  rest.forEach(r => _sed.subs.set(r.id, splitSeries(r.subseries).name));
  sedPaint();
  sedOfferRest();
}

function sedRemoveAll() {
  const n = _sed.rows.length + _sed.out.size;
  if (!confirm(`Take ${n} ${seriesNoun(_sed.kind, n)} out of their series?`)) return;
  _sed.rows.forEach(id => _sed.out.add(id));
  _sed.rows = [];
  saveSeriesEditor();
}

function saveSeriesEditor() {
  if (!_sed) return;
  const { kind } = _sed;
  const typed = (document.getElementById('sedName')?.value || '').trim();
  if (_sed.rows.length && !typed) { document.getElementById('sedName').focus(); return; }
  const name = canonicalSeries(kind, typed);
  const numbered = document.getElementById('sedNumber')?.checked;
  const plan = new Map(sedNumbers().map(n => [n.id, n]));
  const arr = collectionArray(kind);
  let changed = 0;
  for (let i = 0; i < arr.length; i++) {
    const r = arr[i];
    let series, subseries;
    if (_sed.out.has(r.id)) { series = ''; subseries = ''; }
    else if (plan.has(r.id)) {
      const p = plan.get(r.id);
      series = joinSeries(name, numbered ? p.series : splitSeries(r.series).number);
      const subName = canonicalSeries(kind, p.sub);
      subseries = joinSeries(subName, numbered ? p.subNumber : (textKey(subName) === textKey(splitSeries(r.subseries).name) ? splitSeries(r.subseries).number : ''));
    } else continue;
    if (seriesText(r.series) === series && seriesText(r.subseries) === subseries) continue;
    const next = { ...r, series, subseries };
    // Ignored gaps belong to a series (books): moving to another drops them,
    // and so do its places in that series' reading orders.
    const left = kind === 'books' && seriesKey(splitSeries(series).name) !== seriesKeyOf(r);
    if (left) Object.assign(next, { ignoredGaps: [], chronoOrder: null, customOrder: null, customOrders: null, orderGaps: null });
    arr[i] = SERIES_NORMALIZE[kind](next);
    // …but its missing-book rows stay with the series it left, on another of its books.
    if (left) handOverOrderGaps(arr, r, r.id);
    changed++;
  }
  const kept = _sed.rows.length, out = _sed.out.size;
  closeSeriesEditor();
  if (changed) SERIES_SAVE[kind]();
  renderPage();
  if (typeof refreshSeriesSheet === 'function') refreshSeriesSheet();
  if (typeof bulkActive === 'function' && bulkActive()) paintBulk();
  flashBanner(!changed ? 'Nothing changed.'
    : kept ? `Saved ${name}: ${kept} ${seriesNoun(kind, kept)}${out ? `, ${out} taken out` : ''}.`
    : `Took ${out} ${seriesNoun(kind, out)} out of their series.`);
}

function handleSeriesEdBackdrop(e) {
  if (e.target === document.getElementById('seriesEdModal')) closeSeriesEditor();
}

// ─── dragging a card by its handle ────────────────────────────────────
// Pointer events, so it works with a finger as well as a mouse (HTML5
// drag-and-drop does not fire for touch on iPhone). The card follows the
// pointer; the list reorders around it as it crosses the others' middles.
// Shared with the reading-order sheet (reading-orders.js): `handles` picks
// the handles, `active` says the sheet is open, and `onDrop` gets the ids
// (each card's data-id) in their new order.
function dragList(handles, active, onDrop) {
  let drag = null;
  document.addEventListener('pointerdown', e => {
    const handle = e.target.closest?.(handles);
    if (!handle || !active()) return;
    e.preventDefault();
    const card = handle.closest('[data-id]');
    handle.setPointerCapture?.(e.pointerId);
    drag = { card, startY: e.clientY, pointerId: e.pointerId };
    card.classList.add('sed-dragging');
  });
  document.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    e.preventDefault();
    const { card } = drag;
    const list = card.parentElement;
    card.style.transform = `translateY(${e.clientY - drag.startY}px)`;
    const others = [...list.children].filter(c => c !== card);
    const next = others.find(c => { const b = c.getBoundingClientRect(); return e.clientY < b.top + b.height / 2; }) || null;
    if (card.nextElementSibling !== next) {
      const top = card.getBoundingClientRect().top;
      list.insertBefore(card, next);
      // Keep the card under the finger after it moved in the list.
      drag.startY += card.getBoundingClientRect().top - top;
      card.style.transform = `translateY(${e.clientY - drag.startY}px)`;
    }
  }, { passive: false });
  const end = e => {
    if (!drag || (e && e.pointerId !== drag.pointerId)) return;
    const { card } = drag;
    drag = null;
    card.classList.remove('sed-dragging');
    card.style.transform = '';
    if (!active()) return;
    onDrop([...card.parentElement.querySelectorAll('[data-id]')].map(c => /^-?\d+$/.test(c.dataset.id) ? Number(c.dataset.id) : c.dataset.id));
  };
  document.addEventListener('pointerup', end);
  document.addEventListener('pointercancel', end);
}
dragList('#sedList .sed-handle', () => !!_sed, ids => { _sed.rows = ids; sedPaint(); });

// ─── where it opens from ──────────────────────────────────────────────
// A detail sheet's series line: that title's whole series.
document.addEventListener('click', e => {
  const b = e.target.closest?.('[data-series-edit]');
  if (!b) return;
  const [kind, id] = b.dataset.seriesEdit.split(':');
  if (typeof closeDetail === 'function') closeDetail();
  openSeriesEditor(kind, [Number(id)]);
});

// The series line for a detail sheet: tappable, opening the editor.
function seriesFact(kind, r) {
  const line = seriesLine(r);
  return line ? `<button type="button" class="set-link" data-series-edit="${kind}:${r.id}" title="Edit the series">${esc(line)}</button>` : '';
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.getElementById('seriesEdModal')?.classList.contains('open')) closeSeriesEditor();
});
