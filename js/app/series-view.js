// series-view.js — the Books tab's Series view: one row per series instead
// of one card per book, with a completeness strip, the gaps in words, and the
// volumes on demand (inline on wider screens, a bottom sheet on phones).
//
// Built on what "What am I missing?" already uses, so the two always agree:
// grouping by seriesKey(splitSeries(series).name), display names from
// seriesSpellings(), and the gaps from seriesStatus() over ALL of a series'
// books — gaps describe the library, not the current filter. The list itself
// is render()'s filtered, book-level _filteredCache, grouped.

const SERIES_SORTS = [
  ['entries-books', 'Most books'], ['entries-name', 'Series A–Z'],
  ['entries-author', 'Author A–Z (surname)'], ['entries-added', 'Newest added'],
];
const _openSeries = new Set();          // series expanded inline (wider screens)
let _seriesCache = { key: null, entries: [] };
let _jumpSeries = null;                 // the series a Data check tap is turning to (jumpToSeries)
let _seriesStatusCache = { at: -1, byKey: new Map() };
const phoneWidth = () => window.matchMedia && matchMedia('(max-width: 480px)').matches;

// seriesStatus() is a pass over the whole library; once per change of it.
function seriesStatusByKey() {
  if (_seriesStatusCache.at !== _booksMutation) {
    _seriesStatusCache = { at: _booksMutation, byKey: new Map(seriesStatus().map(s => [s.key, s])) };
  }
  return _seriesStatusCache.byKey;
}

// An omnibus filed in a series (or sub-series) with no number of its own
// sits at the numbers of its whole-book stories there: "#16–20".
const topKeyOf = b => seriesKey(splitSeries(b.series).name);
const subKeyOf = b => seriesKey(splitSeries(b.subseries).name);
const heldTop = b => b.stories ? wholeStoryNumbers(b, topKeyOf(b)) : [];
const heldSub = b => b.stories && subKeyOf(b) ? wholeStoryNumbers(b, topKeyOf(b), subKeyOf(b)) : [];
const isVolume = n => Number.isInteger(n) && n >= 1;
const ownOrHeld = (own, held) => own.length ? own : held;
const topNumbers = b => ownOrHeld(seriesNumbers(splitSeries(b.series).number), heldTop(b));
const firstNumber = b => { const n = topNumbers(b); return n.length ? Math.min(...n) : Infinity; };
const isWholeOwned = b => topNumbers(b).some(isVolume);
// A member whose volumes are all its stories: the sheet lists those stories, not it.
const onlyHeld = (b, sub) => !(sub ? subNumbers(b) : seriesNumbers(splitSeries(b.series).number)).length && (sub ? heldSub(b) : heldTop(b)).length > 0;

// ─── grouping ─────────────────────────────────────────────────────────
// Every book of the library by its series key, built once per library change.
// Each series used to scan the whole library for its own books, folding every
// series name again each time: series × books, a second or more on a phone.
let _membersByKey = { at: -1, arr: null, map: null };
function seriesMembersByKey() {
  if (_membersByKey.at === _booksMutation && _membersByKey.arr === books && _membersByKey.map) return _membersByKey.map;
  const map = new Map();
  for (const b of books) {
    const name = splitSeries(b.series).name;
    const k = seriesKey(name);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(b);
  }
  _membersByKey = { at: _booksMutation, arr: books, map };
  return map;
}
// -> [{ kind: 'series' | 'book', key, name, members, ... }] in the sort's order.
function seriesEntries(filtered, sort) {
  const cacheKey = `${_filteredCacheKey}|${sort}|${_universe}`;
  if (_seriesCache.key === cacheKey) return _seriesCache.entries;
  const spell = seriesSpellings();
  const status = seriesStatusByKey();
  const groups = new Map();
  const entries = [];
  for (const b of filtered) {
    const name = splitSeries(b.series).name;
    if (!name) { entries.push({ kind: 'book', key: `b:${b.id}`, name: b.title, members: [b] }); continue; }
    const k = seriesKey(name);
    if (!groups.has(k)) {
      const g = { kind: 'series', key: k, name: spell.get(k) || name, members: [] };
      groups.set(k, g); entries.push(g);
    }
    groups.get(k).members.push(b);
  }
  for (const e of entries) {
    e.members.sort((a, b) => firstNumber(a) - firstNumber(b) || titleSortKey(a.title).localeCompare(titleSortKey(b.title)));
    e.added = Math.max(...e.members.map(b => b.id));
    e.firstAuthor = (e.members[0].author || '').split(', ')[0];
    if (e.kind !== 'series') continue;
    const st = status.get(e.key);
    e.all = seriesMembersByKey().get(e.key) || [];
    e.max = st ? Math.max(...st.have) : 0;
    e.have = new Set(st ? st.have : []);
    e.missing = st ? st.missing : [];
    e.ignored = st ? st.ignored : [];
    e.other = e.members.filter(b => !isWholeOwned(b)).length;
    e.subs = subSections(e);
  }
  const byName = (a, b) => titleSortKey(a.name).localeCompare(titleSortKey(b.name));
  const cmp = {
    'entries-books':  (a, b) => b.members.length - a.members.length || byName(a, b),
    'entries-name':   byName,
    'entries-author': (a, b) => authorSortKey(a.firstAuthor).localeCompare(authorSortKey(b.firstAuthor)) || byName(a, b),
    'entries-added':  (a, b) => b.added - a.added,
  }[sort] || ((a, b) => b.members.length - a.members.length || byName(a, b));
  entries.sort(cmp);
  _seriesCache = { key: cacheKey, entries };
  return entries;
}

// ─── sub-series sections ──────────────────────────────────────────────
// A series whose books carry a `subseries` ("Cosmere" > "The Mistborn Saga #3")
// gets one section per sub-series, each with its own strip and gaps, counted
// on the sub-series' own numbers. Books without a sub-series fall in a last,
// unnamed section. -> null when no book in the series has a sub-series.
const subNumbers = b => seriesNumbers(splitSeries(b.subseries).number);
const firstSubNumber = b => { const n = ownOrHeld(subNumbers(b), heldSub(b)); return n.length ? Math.min(...n) : Infinity; };
const isWholeSub = b => ownOrHeld(subNumbers(b), heldSub(b)).some(isVolume);

function subSections(e) {
  if (!e.members.some(b => splitSeries(b.subseries).name)) return null;
  const spell = new Map();                       // display name per sub-series key
  const groups = new Map();
  const add = (map, b, name) => {
    const k = name ? seriesKey(name) : '';
    if (!map.has(k)) map.set(k, { key: k, name: k ? (spell.get(k) || name) : '', members: [] });
    map.get(k).members.push(b);
  };
  e.all.forEach(b => { const n = splitSeries(b.subseries).name; if (n) { const k = seriesKey(n); if (!spell.has(k)) spell.set(k, n); } });
  e.members.forEach(b => add(groups, b, splitSeries(b.subseries).name));
  const inLibrary = new Map();                   // every book of the series, for the gaps
  e.all.forEach(b => { const k = seriesKey(splitSeries(b.subseries).name); if (k) (inLibrary.get(k) || inLibrary.set(k, []).get(k)).push(b); });
  const subs = [...groups.values()];
  // Whole books inside an omnibus that name a sub-series ("The Horus Heresy
  // #17"): owned volumes of it, wherever the omnibus itself is filed.
  const held = storiesOfSeries(e.key).filter(h => h.story.book && h.sub);
  for (const g of subs) {
    g.hits = g.key ? held.filter(h => h.sub === g.key) : [];
    g.members.sort((a, b) => firstSubNumber(a) - firstSubNumber(b) || firstNumber(a) - firstNumber(b) || titleSortKey(a.title).localeCompare(titleSortKey(b.title)));
    const all = g.key ? inLibrary.get(g.key) || g.members : g.members;
    const have = new Set(), ignored = new Set();
    all.forEach(b => { subNumbers(b).filter(n => Number.isInteger(n) && n >= 1 && n <= 500).forEach(n => have.add(n)); (b.ignoredGaps || []).forEach(n => ignored.add(n)); });
    g.hits.forEach(h => seriesNumbers(h.number).filter(n => Number.isInteger(n) && n >= 1 && n <= 500).forEach(n => have.add(n)));
    g.have = have;
    g.max = have.size ? Math.max(...have) : 0;
    g.missing = []; g.ignored = [];
    for (let n = 1; n <= g.max; n++) if (!have.has(n)) (ignored.has(n) ? g.ignored : g.missing).push(n);
    g.other = g.members.filter(b => g.key && !isWholeSub(b)).length;
    g.read = g.members.filter(b => b.status === 'read').length;
    g.dupes = dupIds(g.members, g.key ? b => splitSeries(b.subseries).number : b => splitSeries(b.series).number);
    g.order = Math.min(...g.members.map(firstNumber));
  }
  // The parent's own numbers say nothing when the numbering lives in the sub-series.
  e.other = subs.reduce((t, g) => t + g.other, 0);
  e.wholeCount = subs.reduce((t, g) => t + (g.key ? g.members.length - g.other : 0), 0);
  subs.sort((a, b) => (!a.key) - (!b.key) || a.order - b.order || a.name.localeCompare(b.name));
  return subs;
}

// ─── pieces ───────────────────────────────────────────────────────────
// "Owned 1 to 28, missing 4, 6, 13–15" — the strip's text, for screen readers.
function stripLabel(e) {
  if (!e.max) return '';
  const parts = [`Owned numbers 1 to ${e.max}`];
  parts.push(e.missing.length ? `missing ${compressRanges(e.missing)}` : 'none missing');
  if (e.ignored.length) parts.push(`ignoring ${compressRanges(e.ignored)}`);
  return parts.join(', ');
}

// One equal segment per number from #1 to the highest owned, as hard stops.
function stripStyle(e) {
  if (!e.max) return '';
  const missing = new Set(e.missing), ignored = new Set(e.ignored);
  const stops = [];
  for (let n = 1; n <= e.max; n++) {
    const c = e.have.has(n) ? 'var(--owned)' : ignored.has(n) ? 'var(--gray-400)' : missing.has(n) ? 'var(--missing)' : 'var(--owned)';
    stops.push(`${c} ${((n - 1) / e.max * 100).toFixed(3)}% ${(n / e.max * 100).toFixed(3)}%`);
  }
  return `background: linear-gradient(to right, ${stops.join(', ')})`;
}

function seriesLabel(e) {
  const total = e.all.length, shown = e.members.length;
  const books = shown === total ? `${shown} book${shown === 1 ? '' : 's'}` : `${shown} of ${plural(total, 'book')}`;
  const bits = [`<strong>${books}</strong>`];
  if (e.subs) { const n = e.subs.filter(g => g.key).length; bits.push(`${n} sub-series`); const gaps = e.subs.reduce((t, g) => t + g.missing.length, 0); if (gaps) bits.push(`${gaps} gap${gaps === 1 ? '' : 's'}`); }
  if (e.max) bits.push(`#1–${e.max}`, e.missing.length ? `${e.missing.length} gap${e.missing.length === 1 ? '' : 's'}` : 'no gaps');
  if (e.other) bits.push(`+${e.other} other`);
  return bits.join(' · ');
}

// The phone card's right-hand note: "3 gaps in #1–28" or "#1–95, no gaps".
const phoneNote = e => !e.max ? '' : e.missing.length
  ? `<span class="series-gaps">${e.missing.length} gap${e.missing.length === 1 ? '' : 's'} in #1–${e.max}</span>`
  : `<span>#1–${e.max}, no gaps</span>`;

// The Series view's select button: "Select this book" for a one-book series.
const selectSeriesLabel = n => n === 1 ? 'Select this book' : `Select these ${n} books`;
// "2 of 5 read"; a one-book series just says whether it is read.
const readOfLabel = (read, n) => n === 1 ? (read ? 'read' : 'unread') : `${read} of ${n} read`;

const gapText = e => e.missing.length ? `Missing ${compressRanges(e.missing, '#').replace(/–#/g, '–')}` : '';

function topAuthors(members) {
  const count = new Map();
  members.forEach(b => String(b.author || '').split(', ').filter(Boolean).forEach(a => count.set(a, (count.get(a) || 0) + 1)));
  const sorted = [...count].sort((a, b) => b[1] - a[1]).map(([a]) => a);
  return sorted.slice(0, 2).join(', ') + (sorted.length > 2 ? ` +${sorted.length - 2}` : '');
}

const TILE_COLORS = ['#1F4E79', '#8B3A2B', '#3B3B58', '#2F4F3E', '#4A2C4A', '#2E6B8A', '#5C4A1E', '#3A2A2A', '#1D3B4F', '#6B2F2F'];
function tileColor(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return TILE_COLORS[h % TILE_COLORS.length]; }
const initials = s => String(s).replace(/^(the|a|an)\s+/i, '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('') || '?';

// The first member with a cover; otherwise an initials tile the lazy cover
// loader can fill in (data-book-id, see getCoverObserver).
function seriesCover(e, cls = 'series-cover') {
  const withCover = e.members.find(b => b.coverUrl || (_coverCache[b.id] && !['none', 'pending'].includes(_coverCache[b.id])));
  if (withCover) return `<img class="${cls} series-cover-img" src="${esc(withCover.coverUrl || _coverCache[withCover.id])}" alt="" loading="lazy" decoding="async">`;
  return `<span class="${cls} series-tile" data-book-id="${e.members[0].id}" aria-hidden="true" style="background:${tileColor(e.name)}">${esc(initials(e.name))}</span>`;
}

// A row's thumbnail in the phone sheet: the book's cover when it has one
// (a story shows the book that holds it), else a colored tile that the cover
// loader fills in once it scrolls into view (data-book-id, see getCoverObserver).
function volTile(b, colorKey) {
  const c = b.coverUrl || _coverCache[b.id];
  if (c && c !== 'none' && c !== 'pending') return `<img class="vol-row-tile" src="${esc(c)}" alt="" loading="lazy" decoding="async">`;
  return `<span class="vol-row-tile series-tile" data-book-id="${b.id}" aria-hidden="true" style="background:${tileColor(colorKey)}"></span>`;
}

const FMT_BADGE = { physical: ['badge-physical', 'Physical'], ebook: ['badge-ebook', 'E-book'], audio: ['badge-audio', 'Audiobook'] };   // icons: custom-icons.js
const formatBadges = members => [...new Set(members.flatMap(b => formatsOf(b)))]
  .map(f => `<span class="badge ${(FMT_BADGE[f] || [''])[0]}">${FMT_BADGE[f] ? `${ico('books', f)} ${FMT_BADGE[f][1]}` : esc(f)}</span>`).join('');

// A volume as a number tile (the mockup's chip): the number big, the formats
// as P / E / A under it. Filled = read, outlined = owned and unread, dashed
// orange = needs fixing (two books on one number), dashed grey = a companion
// work off the numbering. The title is in the tooltip and read out to screen
// readers; tapping opens the book.
const FMT_LETTER = { physical: 'P', ebook: 'E', audio: 'A' };
const fmtLetters = b => ['physical', 'ebook', 'audio'].filter(f => formatsOf(b).includes(f)).map(f => FMT_LETTER[f]).join(' ');
const shortLabel = t => { const w = String(t).replace(/^(the|a|an)\s+/i, '').split(/\s+/)[0] || '?'; return w.length > 9 ? w.slice(0, 8) + '…' : w; };
const STATE_WORD = { read: 'read', reading: 'reading', want: 'owned, unread', 'not-interested': 'not interested' };

// ids of books sharing a number inside one group of volumes
function dupIds(members, numOf) {
  const by = new Map();
  members.forEach(b => seriesNumbers(numOf(b)).forEach(n => { (by.get(n) || by.set(n, []).get(n)).push(b.id); }));
  return new Set([...by.values()].filter(ids => ids.length > 1).flat());
}

function volumeChip(b, inSub, dupes, current) {
  const own = inSub ? splitSeries(b.subseries).number : splitSeries(b.series).number;
  const raw = own || compressRanges(inSub ? heldSub(b) : heldTop(b));
  const whole = inSub ? isWholeSub(b) : isWholeOwned(b);
  const fix = dupes && dupes.has(b.id);
  const cls = ['vol-chip', 'vol-' + (b.status === 'not-interested' ? 'skip' : b.status || 'want'), whole || !raw ? '' : 'vol-other', fix ? 'vol-fix' : '', current ? 'is-current' : ''].filter(Boolean).join(' ');
  const state = [STATE_WORD[b.status] || '', fix ? 'needs fixing: two books share this number' : ''].filter(Boolean).join(', ');
  const era = inSub && b.subsubseries ? ` · ${seriesText(b.subsubseries)}` : '';
  return `<button type="button" class="${cls}" data-detail="books:${b.id}" title="${esc(b.title + era + ' (' + state + ')')}">
      <span class="vol-n">${raw ? esc(raw) : esc(shortLabel(b.title))}</span><span class="vol-fmt">${esc(fmtLetters(b))}</span>
      <span class="sr-only">${esc(b.title)}${esc(era)}, ${esc(state)}</span></button>`;
}

// The first volume after `from` (or from the start) that is still to read.
function nextUnread(members, from) {
  const i = from ? members.indexOf(from) : -1;
  return members.slice(i + 1).find(b => b.status !== 'read' && b.status !== 'not-interested') || null;
}

function subSectionHtml(e, g) {
  return `<section class="series-sub">
      <div class="series-sub-head">
        <h3 class="series-sub-title">${esc(g.name || 'Not in a sub-series')}</h3>
        <span class="series-label"><strong>${g.members.length} book${g.members.length === 1 ? '' : 's'}</strong>${g.max ? ` · #1–${g.max} · ${g.missing.length ? `${g.missing.length} gap${g.missing.length === 1 ? '' : 's'}` : 'no gaps'}` : ''}${g.other ? ` · +${g.other} other` : ''} · ${g.read} read</span>
      </div>
      ${g.max ? `<div class="series-strip" role="img" aria-label="${esc(stripLabel(g))}" style="${stripStyle(g)}"></div>
      <div class="series-gaps">${esc(gapText(g))}</div>` : ''}
      <div class="vol-chips">${g.members.map(b => volumeChip(b, !!g.key, g.dupes)).join('')}</div>
      <div class="series-sub-foot">
        <span class="series-sub-progress" role="img" aria-label="${readOfLabel(g.read, g.members.length)}"><span style="width:${Math.round(100 * g.read / g.members.length)}%"></span></span>
        <span>${nextUnread(g.members) ? `Next unread: ${esc(nextUnread(g.members).title)}` : 'All read'}</span>
        ${g.dupes.size ? `<span class="series-fix">${g.dupes.size} books share a number</span>` : ''}
      </div>
    </section>`;
}

function seriesRow(e) {
  if (e.kind === 'book') {
    const b = e.members[0];
    return `<div class="series-row is-book" data-detail="books:${b.id}" tabindex="0" role="button" aria-label="${esc(b.title)} — details">
        ${seriesCover(e)}
        <div class="series-main"><div class="series-name">${esc(b.title)}</div><div class="series-authors">${esc(b.author || '')}</div></div>
        <div class="series-progress"></div>
        <div class="series-meta">${formatBadges(e.members)}<span class="badge ${statusClass('books', b.status)}">${esc(statusLabel('books', b.status))}</span></div>
        <span class="series-chev-space" aria-hidden="true"></span>
      </div>`;
  }
  const open = _openSeries.has(e.key) && !phoneWidth();
  const id = 'vols-' + e.key.replace(/[^a-z0-9]+/gi, '-');
  const read = e.members.filter(b => b.status === 'read').length;
  const whole = e.subs ? e.wholeCount : e.members.filter(isWholeOwned).length;
  return `<div class="series-block${open ? ' open' : ''}">
      <div class="series-row" data-series="${esc(e.key)}">
        ${seriesCover(e)}
        <div class="series-main"><div class="series-name">${esc(e.name)}</div><div class="series-authors">${esc(topAuthors(e.members))}</div></div>
        <div class="series-progress">
          <div class="series-label">${seriesLabel(e)}</div>
          ${e.max ? `<div class="series-strip" role="img" aria-label="${esc(stripLabel(e))}" style="${stripStyle(e)}"></div>` : ''}
          <div class="series-gaps">${esc(gapText(e))}</div>
          <div class="series-foot"><span>${e.members.length} book${e.members.length === 1 ? '' : 's'}</span>${phoneNote(e)}</div>
        </div>
        <div class="series-meta">${formatBadges(e.members)}<span class="series-read">${readOfLabel(read, e.members.length)}</span></div>
        <button type="button" class="series-chev" data-series-toggle="${esc(e.key)}" aria-expanded="${open}" aria-controls="${id}"
                aria-label="${open ? 'Hide' : 'Show'} volumes of ${esc(e.name)}">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
        </button>
      </div>
      ${open ? `<div class="series-vols" id="${id}">
        <div class="series-vols-head">
          <span>${whole} numbered${e.other ? ` · ${e.other} other (dashed)` : ''}. Tap a volume for its details.</span>
          <button type="button" class="btn" data-series-select="${esc(e.key)}">${selectSeriesLabel(e.members.length)}</button>
        </div>
        ${orderBarHtml(e.key)}
        ${orderListHtml(e.key) || (e.subs ? e.subs.map(g => subSectionHtml(e, g)).join('') : `<div class="vol-chips">${e.members.map(b => volumeChip(b, false, dupIds(e.members, m => splitSeries(m.series).number))).join('')}</div>`)}
        ${seriesStoriesHtml(e.key)}
      </div>` : ''}
    </div>`;
}

const SERIES_LEGEND = `<div class="series-legend" aria-hidden="true">
  <span><i class="lg lg-read"></i>Read</span><span><i class="lg lg-owned"></i>Owned, unread</span>
  <span><i class="lg lg-fix"></i>Needs fixing</span><span>P physical · E ebook · A audiobook</span></div>`;

// ─── render (called by render() in Series mode) ───────────────────────
function renderSeriesView(all, sort, grid) {
  const filtered = all.filter(inUniverse);
  paintSeriesSide();
  const entries = seriesEntries(filtered, sort);
  if (_jumpSeries) {
    // A Data check tap: turn to the page that holds its series.
    const at = entries.findIndex(e => e.key === _jumpSeries);
    if (at >= 0) currentPage = Math.floor(at / PAGE_SIZE) + 1;
  }
  const totalPages = Math.max(1, Math.ceil(entries.length / PAGE_SIZE));
  if (currentPage > totalPages) currentPage = totalPages;
  const page = entries.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const summary = document.getElementById('booksSummary');
  if (summary) {
    const n = entries.length.toLocaleString(), shown = filtered.length.toLocaleString(), allN = books.length.toLocaleString();
    summary.innerHTML = `<strong>${n} ${entries.length === 1 ? 'entry' : 'entries'}</strong> · ${filtered.length === books.length ? `${allN} book${books.length === 1 ? '' : 's'}` : `${shown} of ${allN} book${books.length === 1 ? '' : 's'}`}`;
    summary.hidden = false;
  }
  grid.className = 'series-list';
  grid.innerHTML = SERIES_LEGEND + (page.length ? page.map(seriesRow).join('') : '<p class="series-none">Nothing in this group matches the filters.</p>');
  const obs = getCoverObserver();
  grid.querySelectorAll('[data-book-id]').forEach(el => obs.observe(el));
  renderPagination(entries.length, totalPages);
  refreshSeriesSheet();
}

// The sort menu offers the Series view's orders in Series mode and the
// book orders otherwise, keeping each mode's last choice.
const BOOK_SORT_VALUES = ['added-desc', 'added-asc', 'updated-desc', 'title-asc', 'title-desc', 'author-asc', 'rating-desc', 'copies-desc', 'finished-desc', 'series-asc'];
const _sortChoice = { books: readSortPref('books', BOOK_SORT_VALUES, null), series: readSortPref('series', SERIES_SORTS.map(s => s[0]), 'entries-books') };
let _sortOptionsBook = null;
function syncSortOptions() {
  const sel = document.getElementById('sortSelect');
  if (!sel) return;
  if (_sortOptionsBook === null) {
    _sortOptionsBook = sel.innerHTML;
    sel.dataset.mode = 'books';
    if (_sortChoice.books) sel.value = _sortChoice.books;
  }
  const series = viewMode === 'series';
  const isSeriesNow = sel.dataset.mode === 'series';
  if (series === isSeriesNow) return;
  _sortChoice[isSeriesNow ? 'series' : 'books'] = sel.value;
  sel.innerHTML = series ? SERIES_SORTS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('') : _sortOptionsBook;
  sel.dataset.mode = series ? 'series' : 'books';
  const want = _sortChoice[series ? 'series' : 'books'];
  if (want && [...sel.options].some(o => o.value === want)) sel.value = want;
  else sel.selectedIndex = 0;
}

// ─── expanding ────────────────────────────────────────────────────────
function seriesEntryByKey(key) {
  return (_seriesCache.entries || []).find(e => e.key === key);
}

function toggleSeries(key) {
  if (phoneWidth()) { openSeriesSheet(key); return; }
  if (_openSeries.has(key)) _openSeries.delete(key); else _openSeries.add(key);
  render();
  document.querySelector(`[data-series-toggle="${CSS.escape(key)}"]`)?.focus();
}

function selectSeriesBooks(key) {
  const e = seriesEntryByKey(key);
  if (!e) return;
  closeSeriesSheet();
  startBulk('books', e.members.map(b => b.id));
}

// ─── the phone sheet ──────────────────────────────────────────────────
let _sheetKey = null, _sheetReturn = null;

function openSeriesSheet(key, redraw = false) {
  const e = seriesEntryByKey(key);
  if (!e) return;
  _sheetKey = key;
  if (!redraw) _sheetReturn = document.activeElement;
  const read = e.members.filter(b => b.status === 'read').length;
  const byNumber = new Map();
  e.members.forEach(b => seriesNumbers(splitSeries(b.series).number).forEach(n => { if (!byNumber.has(n)) byNumber.set(n, b); }));
  const ignored = new Set(e.ignored);
  // Numbers held by a whole book inside an omnibus or box set.
  const inSet = new Map();
  storiesOfSeries(e.key).filter(h => h.story.book && !h.sub).forEach(h =>
    seriesNumbers(h.number).forEach(n => { if (!inSet.has(n)) inSet.set(n, h); }));
  // Every number from #1 to the highest owned, plus whatever else the series
  // holds (#0, #3.5, unnumbered), in order.
  const rows = [];
  const seen = new Set();
  for (let n = 1; n <= e.max; n++) {
    const b = byNumber.get(n);
    if (b) { if (!seen.has(b.id)) { rows.push({ at: n, b }); seen.add(b.id); } }
    else if (inSet.has(n)) rows.push({ at: n, hit: inSet.get(n) });
    else rows.push({ at: n, gap: n, ignored: ignored.has(n) });
  }
  e.members.filter(b => !seen.has(b.id) && !onlyHeld(b, false)).forEach(b => rows.push({ at: firstNumber(b), b }));
  rows.sort((x, y) => x.at - y.at);
  const sub = (b, whole) => [whole ? '' : 'Companion work', statusLabel('books', b.status),
    formatsOf(b).map(f => (FMT_BADGE[f] || [, f])[1]).join(', ')].filter(Boolean).join(' · ');
  const rowHtml = (r, canAdd = true, numOf = b => splitSeries(b.series).number, whole = isWholeOwned) => r.hit
        ? `<button type="button" class="vol-row" data-detail="books:${r.hit.book.id}">
             ${volTile(r.hit.book, r.hit.story.title)}
             <span class="vol-row-text"><span class="vol-row-title"><span class="vol-row-n">#${esc(r.hit.number)}</span> ${esc(r.hit.story.title)}</span>
             <span class="vol-row-sub">In ${esc(r.hit.book.title)}${r.hit.story.read ? ' · Read' : ''}</span></span></button>`
        : r.b
        ? `<button type="button" class="vol-row" data-detail="books:${r.b.id}">
             ${volTile(r.b, r.b.title)}
             <span class="vol-row-text"><span class="vol-row-title">${numOf(r.b) ? `<span class="vol-row-n">#${esc(numOf(r.b))}</span> ` : ''}${esc(r.b.title)}</span>
             <span class="vol-row-sub">${esc(sub(r.b, whole(r.b)))}</span></span></button>`
        : `<div class="vol-row vol-gap${r.ignored ? ' vol-ignored' : ''}">
             <span class="vol-row-tile" aria-hidden="true">?</span>
             <span class="vol-row-text"><span class="vol-row-title"><span class="vol-row-n">#${r.gap}</span> Not in your library</span>
             <span class="vol-row-sub">${r.ignored ? 'Gap ignored' : 'Numbering gap'}</span></span>
             ${r.ignored || !canAdd ? '' : `<button type="button" class="btn btn-sm" data-series-add="${r.gap}">Add #${r.gap}</button>`}
           </div>`;
  document.getElementById('seriesBody').innerHTML = `
    <div class="series-sheet-head">
      ${seriesCover(e, 'series-sheet-cover')}
      <div class="series-sheet-headtext">
        <h2 class="detail-title" id="seriesSheetTitle">${esc(e.name)}</h2>
        <div class="series-authors">${esc(topAuthors(e.members))}</div>
        <div class="series-label"><strong>${e.members.length} book${e.members.length === 1 ? '' : 's'}</strong> · ${readOfLabel(read, e.members.length)}</div>
      </div>
      <button type="button" class="series-sheet-close" aria-label="Close" onclick="closeSeriesSheet()">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
    </div>
    ${e.max ? `<div class="series-strip series-strip-lg" role="img" aria-label="${esc(stripLabel(e))}" style="${stripStyle(e)}"></div>
      <div class="series-strip-ends"><span>#1</span><span class="series-gaps">${esc(gapText(e) || 'No gaps')}</span><span>#${e.max}</span></div>` : ''}
    <button type="button" class="btn series-sheet-select" data-series-select="${esc(e.key)}">${selectSeriesLabel(e.members.length)}</button>
    ${orderBarHtml(e.key)}
    <div class="series-sheet-list">
      ${orderListHtml(e.key) || (e.subs ? e.subs.map(g => sheetSubHtml(g, rowHtml)).join('') : rows.map(r => rowHtml(r)).join(''))}
    </div>`;
  const obs = getCoverObserver();
  document.querySelectorAll('#seriesBody [data-book-id]').forEach(el => obs.observe(el));
  document.getElementById('seriesModal').classList.add('open');
  if (!redraw) document.querySelector('#seriesBody .series-sheet-close')?.focus();
}

// One sub-series in the phone sheet: heading, strip, and its volumes with
// the gaps of its own numbering (no "Add" button there: the add form numbers
// the series, not the sub-series).
function sheetSubHtml(g, rowHtml) {
  const rows = [], seen = new Set();
  const by = new Map();
  g.members.forEach(b => subNumbers(b).forEach(n => { if (!by.has(n)) by.set(n, b); }));
  const ign = new Set(g.ignored);
  const inSet = new Map();
  (g.hits || []).forEach(h => seriesNumbers(h.number).forEach(n => { if (!inSet.has(n)) inSet.set(n, h); }));
  for (let n = 1; n <= g.max; n++) {
    const b = by.get(n);
    if (b) { if (!seen.has(b.id)) { rows.push({ at: n, b }); seen.add(b.id); } }
    else if (inSet.has(n)) rows.push({ at: n, hit: inSet.get(n) });
    else rows.push({ at: n, gap: n, ignored: ign.has(n) });
  }
  g.members.filter(b => !seen.has(b.id) && !(g.key && onlyHeld(b, true))).forEach(b => rows.push({ at: firstSubNumber(b), b }));
  rows.sort((x, y) => x.at - y.at);
  const numOf = g.key ? b => splitSeries(b.subseries).number : b => splitSeries(b.series).number;
  const whole = g.key ? isWholeSub : isWholeOwned;
  return `<section class="series-sub">
      <div class="series-sub-head"><h3 class="series-sub-title">${esc(g.name || 'Not in a sub-series')}</h3>
        <span class="series-label"><strong>${g.members.length}</strong> · ${g.read} read${g.max ? ` · ${g.missing.length ? `${g.missing.length} gap${g.missing.length === 1 ? '' : 's'}` : 'no gaps'}` : ''}</span></div>
      ${g.max ? `<div class="series-strip" role="img" aria-label="${esc(stripLabel(g))}" style="${stripStyle(g)}"></div>` : ''}
      ${rows.map(r => rowHtml(r, false, numOf, whole)).join('')}
    </section>`;
}

// Draw the open sheet again after its books changed: an edit, a delete, a
// bulk action or a merge taken while it is open, or a change synced from
// another device. Series mode's render() calls it, so every change that
// redraws the list redraws the sheet too. It keeps the sheet's scroll, the
// focus (no jump to the close button: on iPhone that scrolled the sheet to
// its top), the focus to return to, and the selection marks. A series left
// with no books closes it.
function refreshSeriesSheet() {
  if (_sheetKey === null || !document.getElementById('seriesModal')?.classList.contains('open')) return;
  if (!seriesEntryByKey(_sheetKey)) { closeSeriesSheet(); return; }
  const body = document.getElementById('seriesBody');
  const top = body.scrollTop;
  // The control that had the focus, found again in the new rows by what it does.
  const had = body.contains(document.activeElement) ? document.activeElement : null;
  const sig = had && (['data-detail', 'data-series-add', 'data-series-select', 'data-order-mode', 'data-order-arrange']
    .map(a => had.hasAttribute(a) ? `[${a}="${CSS.escape(had.getAttribute(a))}"]` : '').find(Boolean) || '')
    + (had?.dataset.mode ? `[data-mode="${CSS.escape(had.dataset.mode)}"]` : '');
  openSeriesSheet(_sheetKey, true);
  body.scrollTop = top;
  if (had) (sig && body.querySelector(sig) || body.querySelector('.series-sheet-close'))?.focus({ preventScroll: true });
  // WebKit can settle the scroll of a replaced list a frame later.
  requestAnimationFrame(() => { if (Math.abs(body.scrollTop - top) > 1) body.scrollTop = top; });
  if (typeof bulkActive === 'function' && bulkActive()) paintBulk();
}

function closeSeriesSheet() {
  const m = document.getElementById('seriesModal');
  if (!m || !m.classList.contains('open')) return;
  m.classList.remove('open');
  _sheetKey = null;
  if (_sheetReturn && _sheetReturn.isConnected) _sheetReturn.focus();
}

function handleSeriesBackdrop(ev) {
  if (ev.target === document.getElementById('seriesModal')) closeSeriesSheet();
}

// ─── events ───────────────────────────────────────────────────────────
document.addEventListener('click', ev => {
  const t = ev.target;
  if (!t.closest) return;
  const sel = t.closest('[data-series-select]');
  if (sel) { selectSeriesBooks(sel.dataset.seriesSelect); return; }
  const add = t.closest('[data-series-add]');
  if (add) {
    const e = seriesEntryByKey(_sheetKey);
    closeSeriesSheet();
    if (e) addMissingBook(e.name, Number(add.dataset.seriesAdd));
    return;
  }
  const tog = t.closest('[data-series-toggle]');
  if (tog) { toggleSeries(tog.dataset.seriesToggle); return; }
  // The whole row expands too, except its own controls.
  const row = t.closest('.series-row[data-series]');
  if (row && !t.closest('button, a') && !(typeof bulkActive === 'function' && bulkActive())) toggleSeries(row.dataset.series);
});

// Escape closes the sheet — unless a book's details are open over it, whose
// Escape comes first (window capture runs before the detail sheet's handler).
window.addEventListener('keydown', ev => {
  if (ev.key !== 'Escape' || !document.getElementById('seriesModal')?.classList.contains('open')) return;
  if (document.getElementById('detailModal')?.classList.contains('open') ||
      document.getElementById('orderModal')?.classList.contains('open') ||
      document.getElementById('modal')?.classList.contains('open')) return;
  closeSeriesSheet();
}, true);


// ─── universe sidebar ─────────────────────────────────────────────────
// Series are grouped into "universes" by the part of their name before a
// colon or bracket, so "Star Wars: Legends", "Star Wars" and "Star Wars
// (Unsorted)" sit under one "Star Wars". A group is a universe when it holds
// more than one series or any sub-series; every other series is under "Other
// series". The counts are the whole library; the filters narrow the list.
let _universe = 'all';          // 'all' | 'none' | 'other' | 'u:<key>'
let _uniCache = { at: -1, data: null };
const uniBase = name => name.split(/\s*[:(]/)[0].trim() || name;

function seriesUniverses() {
  if (_uniCache.at === _booksMutation && _uniCache.data) return _uniCache.data;
  const spell = seriesSpellings();
  const groups = new Map();
  let none = 0;
  for (const b of books) {
    const name = splitSeries(b.series).name;
    if (!name) { none++; continue; }
    const k = seriesKey(uniBase(name));
    if (!groups.has(k)) groups.set(k, { key: 'u:' + k, base: uniBase(name), names: new Set(), count: 0, subs: false });
    const g = groups.get(k);
    g.names.add(seriesKey(name)); g.count++;
    if (splitSeries(b.subseries).name) g.subs = true;
  }
  const list = [], byKey = new Map();
  let other = 0;
  for (const g of groups.values()) {
    if (g.names.size > 1 || g.subs) {
      const only = g.names.size === 1 ? [...g.names][0] : '';
      list.push({ key: g.key, label: (only && spell.get(only)) || g.base, count: g.count });
      g.names.forEach(n => byKey.set(n, g.key));
    } else { other += g.count; g.names.forEach(n => byKey.set(n, 'other')); }
  }
  list.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  _uniCache = { at: _booksMutation, data: { list, byKey, other, none } };
  return _uniCache.data;
}

function inUniverse(b) {
  if (_universe === 'all') return true;
  const name = splitSeries(b.series).name;
  if (_universe === 'none') return !name;
  return !!name && seriesUniverses().byKey.get(seriesKey(name)) === _universe;
}

// ─── data checks ──────────────────────────────────────────────────────
// Problems the Series view can see in the library itself. Each names a
// series, so a tap jumps to it. Cached per change of the library.
let _checkCache = { at: -1, list: [] };
function dataChecks() {
  if (_checkCache.at === _booksMutation) return _checkCache.list;
  const spell = seriesSpellings();
  const nm = k => spell.get(k) || k;
  const out = [];
  // 1. two books on one number, at each level of the hierarchy
  const slots = new Map();
  const put = (label, key, num, b) => {
    seriesNumbers(num).forEach(n => { const id = `${label}#${n}`; if (!slots.has(id)) slots.set(id, { label, key, n, ids: [] }); slots.get(id).ids.push(b.id); });
  };
  for (const b of books) {
    const s = splitSeries(b.series), u = splitSeries(b.subseries), v = splitSeries(b.subsubseries);
    if (!s.name) continue;
    const sk = seriesKey(s.name);
    if (s.number) put(nm(sk), sk, s.number, b);
    if (u.name && u.number) put(`${nm(sk)} › ${u.name}`, sk, u.number, b);
    if (u.name && v.name && v.number) put(`${nm(sk)} › ${u.name} › ${v.name}`, sk, v.number, b);
  }
  for (const c of slots.values()) if (c.ids.length > 1)
    out.push({ kind: 'collision', key: c.key, text: `${c.label} #${c.n} is used by ${c.ids.length === 2 ? 'two' : c.ids.length} books.` });
  // 2. a parent with sub-series and only a few of its numbers set: false gaps
  const parents = new Map();
  for (const b of books) {
    const s = splitSeries(b.series); if (!s.name) continue;
    const k = seriesKey(s.name);
    if (!parents.has(k)) parents.set(k, { subs: false, nums: new Set() });
    const p = parents.get(k);
    if (splitSeries(b.subseries).name) p.subs = true;
    seriesNumbers(s.number).filter(n => Number.isInteger(n) && n >= 1).forEach(n => p.nums.add(n));
  }
  for (const [k, p] of parents) {
    const max = p.nums.size ? Math.max(...p.nums) : 0;
    if (p.subs && p.nums.size >= 2 && p.nums.size < max / 2)
      out.push({ kind: 'sparse', key: k, text: `${nm(k)} has ${p.nums.size} numbered books out of #1–${max}, so its gaps are not real. Clear the numbers on the series and keep them on the sub-series.` });
  }
  // 3. one name used as a series on some books and a sub-series on others
  const topKeys = new Map(), subKeys = new Map();
  for (const b of books) {
    const s = splitSeries(b.series).name, u = splitSeries(b.subseries).name;
    if (s) topKeys.set(seriesKey(s), (topKeys.get(seriesKey(s)) || 0) + 1);
    if (u) { const k = seriesKey(u); if (!subKeys.has(k)) subKeys.set(k, { n: 0, parents: new Set(), name: u }); const e = subKeys.get(k); e.n++; e.parents.add(nm(seriesKey(s))); }
  }
  for (const [k, e] of subKeys) if (topKeys.has(k) && ![...e.parents].some(p => seriesKey(p) === k))
    out.push({ kind: 'split', key: k, text: `${e.name} is a series on ${topKeys.get(k)} book${topKeys.get(k) === 1 ? '' : 's'} and a sub-series of ${[...e.parents].join(', ')} on ${e.n}. Merge them.` });
  _checkCache = { at: _booksMutation, list: out };
  return out;
}

function paintSeriesSide() {
  const side = document.getElementById('seriesSide');
  if (!side) return;
  const u = seriesUniverses(), checks = dataChecks();
  const item = (key, label, count) => `<button type="button" class="side-item${_universe === key ? ' on' : ''}" data-universe="${esc(key)}" aria-pressed="${_universe === key}"><span>${esc(label)}</span><span class="side-count">${count.toLocaleString()}</span></button>`;
  const SHOW = 5;
  const row = c => `<li><button type="button" class="check-item" data-check-series="${esc(c.key)}">${esc(c.text)}</button></li>`;
  side.hidden = false;
  side.innerHTML = `
    <nav class="side-nav" aria-label="Universe"><div class="side-head">Universe</div>
      ${item('all', 'All books', books.length)}${u.list.map(x => item(x.key, x.label, x.count)).join('')}
      ${u.other ? item('other', 'Other series', u.other) : ''}${u.none ? item('none', 'No series', u.none) : ''}
    </nav>
    <details class="side-checks"${checks.length && !phoneWidth() ? ' open' : ''}>
      <summary>Data checks · ${checks.length}</summary>
      ${checks.length ? `<ul>${checks.slice(0, SHOW).map(row).join('')}</ul>
        ${checks.length > SHOW ? `<details class="side-more"><summary>${checks.length - SHOW} more</summary><ul>${checks.slice(SHOW).map(row).join('')}</ul></details>` : ''}`
        : '<p class="side-ok">Nothing to fix. Numbers are unique and sub-series are consistent.</p>'}
    </details>`;
}

document.addEventListener('click', ev => {
  const t = ev.target; if (!t.closest) return;
  const uni = t.closest('[data-universe]');
  if (uni) { _universe = uni.dataset.universe; currentPage = 1; render(); return; }
  const chk = t.closest('[data-check-series]');
  if (chk) jumpToSeries(chk.dataset.checkSeries);
});

// Show one series of the list: its universe, the page it is on, expanded
// (or its sheet, on a phone), scrolled to and marked for a moment. A search
// or filter that hides it is cleared, since the tap asked for that series.
function jumpToSeries(k) {
  _universe = seriesUniverses().byKey.get(k) || 'all';
  if (!phoneWidth()) _openSeries.add(k);
  const row = () => document.querySelector(`[data-series-toggle="${CSS.escape(k)}"]`);
  _jumpSeries = k;
  try {
    render();
    if (!row()) {
      document.getElementById('searchInput').value = '';
      for (const f of Object.keys(filters)) filters[f] = newFacet();
      if (typeof syncBookPills === 'function') syncBookPills();
      render();
    }
  } finally { _jumpSeries = null; }
  const tog = row();
  if (!tog) return;
  const block = tog.closest('.series-block');
  block.scrollIntoView({ block: 'start' });
  block.classList.add('jumped');
  setTimeout(() => block.classList.remove('jumped'), 2000);
  if (phoneWidth()) toggleSeries(k);
}
