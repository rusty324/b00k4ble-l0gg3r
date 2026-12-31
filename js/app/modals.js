// modals.js — every Add/Edit modal's open/save/close/delete logic:
// books, wishlist, media, and games (including the store-link
// autofill). Split out of app.js.

// An edit form's header names what it edits ("Edit book – Dune"), so the
// Details, Copies and other form tabs never leave you unsure which item is
// open. The name sits in its own span (lighter, allowed to wrap) and is set as
// text, never HTML. Add forms set the header's textContent, which clears it.
function setEditHeader(headerId, label, name) {
  const h = document.getElementById(headerId);
  h.textContent = label;
  name = (name || '').trim();
  if (!name) return;
  const span = document.createElement('span');
  span.className = 'modal-title-name';
  span.textContent = ' – ' + name;
  h.append(span);
}

// ─── BOOK MODAL ───────────────────────────────────────────────────────
function openAddModal() {
  editingId     = null;
  currentRating = 0;
  document.getElementById('modalTitle').textContent = 'Add a book';

  ['f-title', 'f-subtitle', 'f-author', 'f-year', 'f-series', 'f-seriesIndex', 'f-notes', 'f-coverUrl', 'f-ol', 'f-finished']
    .forEach(id => document.getElementById(id).value = '');
  paintCoverPreview('f-coverUrl');
  // A year a lookup filled on an earlier form is not this form's.
  delete document.getElementById('f-year').dataset.lookupFilled;
  setGenreValues('f-genre', []);
  setLinksField('f', []);
  closeOlAC();
  olHint('');

  setDefaultBookCopy();
  setRadio('status', 'want');
  updateStars(0);
  document.getElementById('fmt-error').style.display = 'none';
  populateDataLists();
  fillSeriesForm('f', 'books', null);
  setStories([]);
  syncIdentifyButtons();
  paintSeriesNav(null);
  document.getElementById('modal').classList.add('open');
  resetDup('books');
  document.getElementById('f-title').focus();
}

function openEditModal(id) {
  const b = books.find(x => x.id === id);
  if (!b) return;

  editingId     = id;
  currentRating = b.rating || 0;

  setEditHeader('modalTitle', 'Edit book', b.title);
  document.getElementById('f-title').value  = b.title;
  document.getElementById('f-subtitle').value = b.subtitle || '';
  document.getElementById('f-year').value = b.year || '';
  delete document.getElementById('f-year').dataset.lookupFilled;   // a saved year is the user's
  document.getElementById('f-author').value = b.author || '';
  document.getElementById('f-finished').value = b.finished || '';
  setSeriesFields(b.series);
  setGenreValues('f-genre', b.genre);
  document.getElementById('f-notes').value  = b.notes || '';
  document.getElementById('f-coverUrl').value = b.coverUrl || '';
  paintCoverPreview('f-coverUrl');
  setLinksField('f', b.links);
  document.getElementById('f-ol').value = '';
  closeOlAC();
  olHint('');

  setBookCopies(b.copies && b.copies.length ? b.copies : [{ id: newCopyId(), format: 'physical' }]);
  setRadio('status', b.status);
  updateStars(currentRating);
  document.getElementById('fmt-error').style.display = 'none';
  populateDataLists();
  fillSeriesForm('f', 'books', b);
  setStories(b.stories);
  syncIdentifyButtons();
  paintSeriesNav(b);
  document.getElementById('modal').classList.add('open');
  resetDup('books');      // a warning left from an earlier add must not linger here
}

// ─── WISHLIST → LIBRARY ("Got it") ────────────────────────────────────
// Bought something on the wishlist: open the matching library tab's add form
// filled in from the wishlist item, so formats, platform, status and the rest
// can be set before saving. The wishlist entry is removed only once that save
// completes; cancelling leaves it where it was and goes back to the wishlist.
// The removal needs nothing special for sync — the save point notices the id
// has gone and leaves a tombstone, like any delete.
let _wishlistMove = null;    // { id, kind, title } while an add form is filling from one

const WISH_TARGET = { book: 'books', movie: 'media', tv: 'media', game: 'games' };
const MOVE_TITLE  = 'Add from your wishlist';

function gotWishlistItem(id) {
  const w = bookWishlist.find(x => x.id === id);
  if (!w) return;
  const kind = WISH_TARGET[w.type] || 'books';
  const set = (fid, v) => { const el = document.getElementById(fid); if (el && v) el.value = v; };
  switchTab(kind);
  if (kind === 'books') {
    openAddModal();
    set('f-title', w.title); set('f-author', w.creator); set('f-notes', w.notes);
    if (w.isbn) fillBookCopy({ isbn: cleanIsbn(w.isbn) });
    setLinksField('f', w.links || []);
    // Held as a missing book in a series' reading order: that series, so the
    // book takes the row's place on save (reading-orders.js placeWishedBook).
    const held = books.find(b => b.series && Object.values(b.orderGaps || {}).some(l => l.some(g => g.wish === id)));
    if (held) set('f-series', splitSeries(held.series).name);
    document.getElementById('modalTitle').textContent = MOVE_TITLE;
  } else if (kind === 'media') {
    openMediaModal(null);
    set('m-title', w.title); set('m-notes', w.notes);
    setMediaRadio('m-type', w.type === 'tv' ? 'tv' : 'movie');
    syncMediaSeasons();
    setLinksField('m', w.links || []);
    document.getElementById('mediaModalTitle').textContent = MOVE_TITLE;
  } else {
    openGameModal(null);
    set('g-title', w.title); set('g-notes', w.notes);
    setLinksField('g', w.links || []);
    gameAutofillSoon();        // a store link ticks its own platform
    document.getElementById('gameModalTitle').textContent = MOVE_TITLE;
  }
  // Set after the open* call, which resets the form state this lives beside.
  _wishlistMove = { id, kind, title: w.title };
  paintDup(kind);              // already in the library? say so before the save
  // A Goodreads link fills in the rest of the book, then goes (goodreads-fill.js).
  if (kind === 'books') fillFromGoodreads(w.links, w.title, w.creator);
}

// After a successful add on `kind`'s form.
// `added`: the book the form just saved, which takes the place of any
// reading-order row standing for the wishlist item (reading-orders.js).
function completeWishlistMove(kind, added) {
  const move = _wishlistMove;
  if (!move || move.kind !== kind) return;
  _wishlistMove = null;
  if (kind === 'books') {
    const before = JSON.stringify(books.map(b => b.orderGaps || null));
    placeWishedBook(move.id, added);
    if (JSON.stringify(books.map(b => b.orderGaps || null)) !== before) save();
    // The description found through a Goodreads link: derived data, kept
    // locally like any found blurb (blurbs.js).
    if (move.blurb && added && !added.blurb) setBlurb('books', added.id,
      { blurb: move.blurb.text, blurbSource: move.blurb.source, blurbUrl: move.blurb.url }, BLURB_SAVE_LOCAL);
  }
  bookWishlist = bookWishlist.filter(w => w.id !== move.id);
  saveWishlist();
  flashBanner(`Moved “${move.title}” from your wishlist into your library.`);
}

// A form closing without that save: the wishlist keeps the item, and the
// view goes back to where the move started.
function cancelWishlistMove() {
  if (!_wishlistMove) return;
  _wishlistMove = null;
  switchTab('wishlist');
}

function closeModal() {
  pendingScanCode = null;
  document.getElementById('modal').classList.remove('open');
  cancelWishlistMove();
}

function handleBackdropClick(e) {
  if (e.target === document.getElementById('modal')) closeModal();
}

// ─── STAR RATING (book modal) ─────────────────────────────────────────
function setRating(val) {
  currentRating = (currentRating === val) ? 0 : val;
  updateStars(currentRating);
}

function updateStars(val) {
  document.querySelectorAll('#modal .star-btn').forEach(btn => {
    btn.classList.toggle('lit', parseInt(btn.dataset.val) <= val);
  });
}

// ─── STAR RATING (media modal) ────────────────────────────────────────
function setMediaRating(val) {
  mediaRating = (mediaRating === val) ? 0 : val;
  updateMediaStars(mediaRating);
}

function updateMediaStars(val) {
  document.querySelectorAll('#mediaModal .star-btn').forEach(btn => {
    btn.classList.toggle('lit', parseInt(btn.dataset.val) <= val);
  });
}


// ─── BOOK SAVE / DELETE ────────────────────────────────────────────────
// A series name typed exactly as another book spells it is kept as typed. A
// new variant of an existing series — "Old Man’s War" where the library says
// "Old Man's War" — takes the library's spelling, so the series does not
// split in two (as + Genre reuses an existing genre's spelling). The book
// being edited is left out, so changing the spelling of a series's only
// book still sticks.
function canonicalSeriesName(name, excludeId) {
  if (!name) return name;
  if (books.some(b => b.id !== excludeId && [b.series, b.subseries, b.subsubseries].some(v => splitSeries(v).name === name))) return name;
  return seriesSpellingsOf('books', excludeId).get(seriesKey(name)) || name;
}

function saveBook() {
  const title = document.getElementById('f-title').value.trim();
  if (!title) { document.getElementById('f-title').focus(); return false; }

  const subtitle   = document.getElementById('f-subtitle').value.trim();
  const year       = document.getElementById('f-year').value.trim();
  const author     = document.getElementById('f-author').value.trim();
  const seriesName = canonicalSeriesName(document.getElementById('f-series').value.trim(), editingId);
  const seriesIdx  = document.getElementById('f-seriesIndex').value.trim();
  const series     = joinSeries(seriesName, seriesIdx);
  const { subseries, subsubseries } = series ? readSeriesForm('f', 'books', editingId) : { subseries: '', subsubseries: '' };
  const coverUrl   = document.getElementById('f-coverUrl').value.trim();
  const links      = readLinksField('f');

  const genre = getGenreValues('f-genre');

  const copies = bookCopiesForSave();
  // A scanned code not yet on any copy goes on the print copy (else the first).
  if (pendingScanCode && !copies.some(c => cleanIsbn(c.isbn) === cleanIsbn(pendingScanCode))) {
    const c = copies.find(x => x.format === 'physical' && !x.isbn) || copies.find(x => !x.isbn);
    if (c) c.isbn = pendingScanCode;
  }

  if (!copies.length) {
    document.getElementById('fmt-error').style.display = 'block';
    return false;
  }
  document.getElementById('fmt-error').style.display = 'none';
  if (editingId === null && dupBlocksSave('books')) return false;

  const status = document.querySelector('input[name="status"]:checked').value;
  const notes  = document.getElementById('f-notes').value.trim();
  // Only a Read book has one; normalizeBook enforces the same.
  const finished = status === 'read' ? document.getElementById('f-finished').value.trim() : '';

  let added = null;
  if (editingId !== null) {
    const i = books.findIndex(b => b.id === editingId);
    if (i !== -1) {
      // Ignored gaps belong to a series: a book moved to another one leaves them behind.
      const sameSeries = seriesKey(splitSeries(series).name) === seriesKey(splitSeries(books[i].series).name);
      const was = books[i];
      books[i] = normalizeBook({ ...books[i], ...renamedBlurb(books[i], title), title, subtitle, year, author, finished, series, subseries, subsubseries, genre, copies, stories: storiesForSave(), status, notes, rating: currentRating, coverUrl, links,
        ...(sameSeries ? {} : { ignoredGaps: [], chronoOrder: null, customOrder: null, customOrders: null, orderGaps: null }) });
      // Its missing-book rows in the old series' orders stay with that series.
      if (!sameSeries) handOverOrderGaps(books, was, editingId);
    }
  } else {
    added = normalizeBook({ id: newId(), title, subtitle, year, author, finished, series, subseries, subsubseries, stories: storiesForSave(), genre, copies, status, notes, rating: currentRating, coverUrl, links });
    books.push(added);
  }

  save();
  if (editingId === null) completeWishlistMove('books', added);
  closeModal();
  render();
  return true;
}

// ─── SAVE AND GO TO THE NEXT / PREVIOUS BOOK OF A SERIES ──────────────
// Editing a book from the Series view offers "Save & previous" and "Save &
// next": save this one, then open the edit form on its neighbour in the
// series, in the order the series is showing (its sections, or the reading
// order picked for it: reading-orders.js). The neighbours are worked out
// when the form opens, so the buttons go where their titles said even if
// this edit renumbers the book. The whole series counts, not only the books
// a filter leaves showing: "next in the series" is the series' next.
let _seriesNav = null;   // { prev, next } book ids while the form offers them

function seriesNeighbours(b) {
  if (activeTab !== 'books' || viewMode !== 'series' || !b) return null;
  const name = splitSeries(b.series).name;
  if (!name) return null;
  const key = seriesKey(name);
  const mode = orderModeOf(key);
  const list = mode === 'series' ? seriesOrderOf(seriesBooksOf(key)) : orderedBooks(key, mode).books;
  const i = list.findIndex(x => x.id === b.id);
  if (i === -1 || list.length < 2) return null;
  return { prev: i > 0 ? list[i - 1].id : null, next: i < list.length - 1 ? list[i + 1].id : null };
}

function paintSeriesNav(b) {
  _seriesNav = seriesNeighbours(b);
  [['f-savePrev', 'prev', 'previous'], ['f-saveNext', 'next', 'next']].forEach(([id, dir, word]) => {
    const btn = document.getElementById(id);
    const to = _seriesNav && _seriesNav[dir] !== null ? books.find(x => x.id === _seriesNav[dir]) : null;
    btn.hidden = !to;
    btn.title = to ? `Save this book, then edit the ${word} one: “${to.title}”` : '';
  });
}

function saveBookAndGo(dir) {
  const to = _seriesNav ? _seriesNav[dir < 0 ? 'prev' : 'next'] : null;
  if (!saveBook()) return;
  if (to === null || !books.some(x => x.id === to)) return;
  openEditModal(to);
  document.querySelector('#modal .modal').scrollTop = 0;
  document.getElementById('f-title').focus({ preventScroll: true });
}

function deleteBook(id) {
  const b = books.find(x => x.id === id);
  if (!b) return;
  if (!confirm(`Delete "${b.title}"?`)) return;
  rememberUndo('books', `Deleted “${b.title}”`, [id]);
  books = books.filter(x => x.id !== id);
  save();
  render();
  flashBanner(`Deleted “${b.title}”.`, true);
}


// ─── WISHLIST MODAL ───────────────────────────────────────────────────
function openWishlistModal(id) {
  if (id !== null) {
    const item = bookWishlist.find(x => x.id === id);
    if (!item) return;
    wishlistEditingId = id;
    document.getElementById('wishlistModalTitle').textContent = 'Edit wishlist item';
    document.getElementById('wl-title').value  = item.title   || '';
    document.getElementById('wl-author').value = item.creator || '';
    document.getElementById('wl-notes').value  = item.notes   || '';
    setLinksField('wl', item.links);
    setRadio('wl-type', item.type || 'book');
  } else {
    wishlistEditingId = null;
    document.getElementById('wishlistModalTitle').textContent = 'Add to wishlist';
    ['wl-title', 'wl-author', 'wl-notes'].forEach(fid => document.getElementById(fid).value = '');
    setLinksField('wl', []);
    // Pre-select type based on active filter (if not 'all')
    const defaultType = (wishlistFilters.type !== 'all') ? wishlistFilters.type : 'book';
    setRadio('wl-type', defaultType);
  }
  syncIdentifyButtons();
  document.getElementById('wishlistModal').classList.add('open');
  // Only when adding: focusing on edit raises the phone keyboard over the
  // form the user opened in order to read it.
  if (wishlistEditingId === null) document.getElementById('wl-title').focus();
  resetDup('wishlist');
}

function closeWishlistModal() {
  pendingScanCode = null;
  document.getElementById('wishlistModal').classList.remove('open');
}

function handleWishlistBackdrop(e) {
  if (e.target === document.getElementById('wishlistModal')) closeWishlistModal();
}

function saveWishlistItem() {
  const title = document.getElementById('wl-title').value.trim();
  if (!title) { document.getElementById('wl-title').focus(); return; }

  const type    = document.querySelector('input[name="wl-type"]:checked')?.value || 'book';
  const creator = document.getElementById('wl-author').value.trim();
  const notes   = document.getElementById('wl-notes').value.trim();
  const links   = readLinksField('wl');

  if (wishlistEditingId === null && dupBlocksSave('wishlist')) return;
  if (wishlistEditingId !== null) {
    const i = bookWishlist.findIndex(x => x.id === wishlistEditingId);
    if (i !== -1) bookWishlist[i] = normalizeWishlistItem({ ...bookWishlist[i], type, title, creator, notes, links });
  } else {
    bookWishlist.push(normalizeWishlistItem({ id: newId(), type, title, creator, notes, links,
      ...(pendingScanCode && type === 'book' ? { isbn: pendingScanCode } : {}) }));
  }

  saveWishlist();
  closeWishlistModal();
  renderWishlist();
}

function deleteWishlistItem(id) {
  const item = bookWishlist.find(x => x.id === id);
  if (!item) return;
  if (!confirm(`Remove "${item.title}" from wishlist?`)) return;
  rememberUndo('wishlist', `Removed “${item.title}” from the wishlist`, [id]);
  bookWishlist = bookWishlist.filter(x => x.id !== id);
  saveWishlist();
  renderWishlist();
  flashBanner(`Removed “${item.title}” from the wishlist.`, true);
}


// ─── MEDIA MODAL ─────────────────────────────────────────────────────
function setMediaRadio(name, val) {
  document.querySelectorAll(`input[name="${name}"]`).forEach(r => {
    r.checked = r.value === val;
    r.closest('.radio-btn').classList.toggle('active', r.value === val);
  });
}

// ─── MEDIA MODAL: EDITIONS & SEASONS ─────────────────────────────────
// Working copies for the open form. Editions are kept for every format even
// while it is unticked, so ticking DVD off and on again does not lose what was
// typed; saveMediaItem() keeps only the ticked ones (and the normalizer
// enforces the same).
let _mediaSeasons     = new Set();  // owned season numbers
let _mediaSeasonCount = null;       // the show's total, when known
let _mediaSeasonShown = 0;          // how many season chips are on offer
let _seasonSeq        = 0;

function setMediaExtras(m) {
  _mediaSeasons     = new Set((m && m.seasons) || []);
  _mediaSeasonCount = (m && m.seasonCount) || null;
  _mediaSeasonShown = 0;
  _seasonSeq++;                     // a count still arriving for the last show is stale
  setMediaCopies(m ? m.copies : []);
  syncMediaSeasons();
}

const mediaTypeIsTv = () => document.querySelector('input[name="m-type"]:checked')?.value === 'tv';

// Shows the Seasons group for TV only, and repaints it.
function syncMediaSeasons() {
  const group = document.getElementById('m-seasons-group');
  if (!group) return;
  const tv = mediaTypeIsTv();
  group.style.display = tv ? '' : 'none';
  if (tv) renderMediaSeasons();
  if (typeof renderMediaCopies === 'function') renderMediaCopies();   // per-copy seasons, and the group's visibility
}

// One chip per season up to whichever is highest: the known total, the
// highest owned, or how far "+ Season" has been pressed. At least one.
function renderMediaSeasons() {
  const box = document.getElementById('m-season-chips');
  if (!box) return;
  const n = Math.max(_mediaSeasonCount || 0, ..._mediaSeasons, _mediaSeasonShown, 1);
  _mediaSeasonShown = n;
  const all = n > 1 && _mediaSeasons.size === n && Math.max(..._mediaSeasons) === n;
  const chips = [];
  for (let i = 1; i <= n; i++) {
    const on = _mediaSeasons.has(i);
    chips.push(`<button type="button" class="fmt-chip season-chip${on ? ' active' : ''}" aria-pressed="${on}"
      aria-label="Season ${i}" onclick="toggleMediaSeason(${i})">${i}</button>`);
  }
  if (n > 1) chips.push(`<button type="button" class="fmt-chip season-all${all ? ' active' : ''}" aria-pressed="${all}"
      onclick="toggleAllMediaSeasons()">All</button>`);
  chips.push(`<button type="button" class="fmt-chip season-add" onclick="addMediaSeason()">+ Season</button>`);
  box.innerHTML = chips.join('');
  const hint = document.getElementById('m-seasons-hint');
  if (hint) hint.textContent = (_mediaSeasonCount
    ? `TMDb lists ${_mediaSeasonCount} season${_mediaSeasonCount === 1 ? '' : 's'}. `
    : '') + "Tap each season you own. Leave them all off if you don't track seasons.";
}

function toggleMediaSeason(i) {
  if (_mediaSeasons.has(i)) _mediaSeasons.delete(i); else _mediaSeasons.add(i);
  renderMediaSeasons();
}

function toggleAllMediaSeasons() {
  const n = _mediaSeasonShown;
  const all = _mediaSeasons.size === n && Math.max(..._mediaSeasons) === n;
  _mediaSeasons = new Set(all ? [] : Array.from({ length: n }, (_, k) => k + 1));
  renderMediaSeasons();
}

// Offers one more season; does not tick it — the chip is there to be tapped.
function addMediaSeason() {
  _mediaSeasonShown++;
  renderMediaSeasons();
}

// Asks TMDb how many seasons the show has. Answers that arrive after the form
// moved on (another pick, closed, switched to Movie) are dropped.
function refreshMediaSeasonCount(tmdbId) {
  if (tmdbId == null || !mediaTypeIsTv() || typeof tmdbSeasonCount !== 'function') return;
  const seq = ++_seasonSeq;
  tmdbSeasonCount(tmdbId).then(n => {
    if (seq !== _seasonSeq || !n || !mediaTypeIsTv() ||
        !document.getElementById('mediaModal').classList.contains('open')) return;
    _mediaSeasonCount = n;
    renderMediaSeasons();
    renderMediaCopies();
  });
}

// After a TMDb or cover-identify pick has set the type and pendingTmdb.
function mediaPicked() {
  syncMediaSeasons();
  if (pendingTmdb) refreshMediaSeasonCount(pendingTmdb.tmdbId);
}

document.querySelectorAll('input[name="m-type"]').forEach(r => r.addEventListener('change', () => {
  syncMediaSeasons();
  const editing = mediaEditingId !== null ? mediaLibrary.find(x => x.id === mediaEditingId) : null;
  refreshMediaSeasonCount(pendingTmdb ? pendingTmdb.tmdbId : editing && editing.tmdbId);
}));

function openMediaModal(id) {
  if (id !== null && id !== undefined) {
    const m = mediaLibrary.find(x => x.id === id);
    if (!m) return;
    mediaEditingId = id;
    mediaRating    = m.rating || 0;
    setEditHeader('mediaModalTitle', 'Edit title', m.title);
    document.getElementById('m-title').value = m.title || '';
    document.getElementById('m-year').value  = m.year  || '';
    setGenreValues('m-genre', m.genre);
    document.getElementById('m-notes').value = m.notes || '';
    document.getElementById('m-posterUrl').value = m.posterUrl || '';
    setLinksField('m', m.links);
    setMediaRadio('m-type',   m.type   || 'movie');
    setMediaRadio('m-status', m.status || 'want');
    updateMediaStars(mediaRating);
    setMediaExtras(m);
    fillSeriesForm('m', 'media', m);
    refreshMediaSeasonCount(m.tmdbId);   // a show may have gained seasons since
  } else {
    mediaEditingId = null;
    mediaRating    = 0;
    document.getElementById('mediaModalTitle').textContent = 'Add title';
    ['m-title', 'm-year', 'm-notes', 'm-posterUrl'].forEach(fid => document.getElementById(fid).value = '');
    setGenreValues('m-genre', []);
    setLinksField('m', []);
    updateMediaStars(0);
    setMediaRadio('m-type',   'movie');
    setMediaRadio('m-status', 'want');
    setMediaExtras(null);
    fillSeriesForm('m', 'media', null);
  }
  pendingTmdb = null;
  paintCoverPreview('m-posterUrl');
  syncTmdbUI();
  document.getElementById('mediaModal').classList.add('open');
  resetDup('media');
  // Only when adding, for the same reason as the wishlist form. With a key
  // set, searching is the faster path than typing every field.
  if (mediaEditingId === null) {
    const tmdbInput = document.getElementById('m-tmdb');
    if (tmdbEnabled() && tmdbInput) tmdbInput.focus();
    else document.getElementById('m-title').focus();
  }
}

function closeMediaModal() {
  pendingScanCode = null;
  pendingTmdb = null;
  closeTmdbAC();
  document.getElementById('mediaModal').classList.remove('open');
  cancelWishlistMove();
}

function handleMediaBackdrop(e) {
  if (e.target === document.getElementById('mediaModal')) closeMediaModal();
}

// "Add as another copy": the next save folds this form into that record.
let _mediaMergeInto = null, _gameMergeInto = null;
function addAsAnotherCopy(id, kind = 'media') {
  if (kind === 'games') { _gameMergeInto = id; saveGameItem(); _gameMergeInto = null; return; }
  _mediaMergeInto = id;
  saveMediaItem();
  _mediaMergeInto = null;
}
// A game of the same name from another year, answered "Separate game": the
// two are marked not-duplicates once the new one exists.
let _gameSeparateFrom = null;
function markGameSeparate(id) { _gameSeparateFrom = id; paintDup('games'); }

function saveMediaItem() {
  const title = document.getElementById('m-title').value.trim();
  if (!title) { document.getElementById('m-title').focus(); return; }
  if (mediaEditingId === null && _mediaMergeInto === null && dupBlocksSave('media')) return;

  const year    = document.getElementById('m-year').value.trim();
  const genre   = getGenreValues('m-genre');
  const notes   = document.getElementById('m-notes').value.trim();
  const links   = readLinksField('m');
  const type    = document.querySelector('input[name="m-type"]:checked')?.value   || 'movie';
  const status  = document.querySelector('input[name="m-status"]:checked')?.value || 'want';
  const copies   = mediaCopiesForSave();
  const { series, subseries, subsubseries } = readSeriesForm('m', 'media', mediaEditingId);
  // With copies, a show's seasons are each copy's (the normalizer unions them).
  const seasons  = type === 'tv' && !copies.length ? [..._mediaSeasons] : [];
  // The field wins; a TMDb pick only fills a blank one.
  const typedPoster = document.getElementById('m-posterUrl').value.trim();
  const tmdb = pendingTmdb ? { ...pendingTmdb, posterUrl: typedPoster || pendingTmdb.posterUrl || '' } : { posterUrl: typedPoster };

  if (mediaEditingId !== null) {
    const i = mediaLibrary.findIndex(x => x.id === mediaEditingId);
    if (i !== -1) {
      mediaLibrary[i] = normalizeMediaItem({ ...mediaLibrary[i], ...renamedBlurb(mediaLibrary[i], title), title, type, year, genre, copies, status, notes, rating: mediaRating, links,
        series, subseries, subsubseries, seasons, seasonCount: _mediaSeasonCount, ...tmdb });
    }
  } else {
    const draft = normalizeMediaItem({ id: newId(), title, type, year, genre, copies, status, notes, rating: mediaRating, links,
      series, subseries, subsubseries, seasons, seasonCount: _mediaSeasonCount, ...tmdb });
    const into = _mediaMergeInto === null ? -1 : mediaLibrary.findIndex(x => x.id === _mediaMergeInto);
    if (into !== -1) mediaLibrary[into] = mergeMediaRecords(mediaLibrary[into], [draft]);
    else mediaLibrary.push(draft);
  }
  _mediaMergeInto = null;

  saveMedia();
  if (mediaEditingId === null) completeWishlistMove('media');
  closeMediaModal();
  renderPage();
}

function deleteMediaItem(id) {
  const m = mediaLibrary.find(x => x.id === id);
  if (!m) return;
  if (!confirm(`Delete "${m.title}"?`)) return;
  rememberUndo('media', `Deleted “${m.title}”`, [id]);
  mediaLibrary = mediaLibrary.filter(x => x.id !== id);
  saveMedia();
  renderPage();
  flashBanner(`Deleted “${m.title}”.`, true);
}


// ─── ALREADY IN YOUR LIBRARY? ─────────────────────────────────────────
// A note under Title, in each add form, the moment what is being added
// matches something already there — typed, or filled in by a search pick,
// a scan or a store link. Saving is never refused outright: the first Save
// shows the note, a second Save adds the copy anyway, since owning two (a
// hardback and a signed copy, say) is legitimate. Edits are not checked.
const DUP_FORMS = {
  books: {
    note: 'f-dup', fields: ['f-title', 'f-subtitle', 'f-author'],
    adding: () => editingId === null,
    draft: () => ({
      title:  document.getElementById('f-title').value,
      subtitle: document.getElementById('f-subtitle').value,
      author: document.getElementById('f-author').value,
      copies: bookCopiesForSave(),
      isbn:   pendingScanCode || '',
    }),
    describe: b => `“${fullTitle(b)}”${b.author ? ` by ${b.author}` : ''}`,
    open: id => { closeModal(); openEditModal(id); },
  },
  // The wishlist: a book already in the library (or inside a box set there),
  // or already on the wishlist. See locateDup.
  wishlist: {
    note: 'wl-dup', fields: ['wl-title', 'wl-author'],
    adding: () => wishlistEditingId === null,
    draft: () => {
      const author = document.getElementById('wl-author').value;
      return { title: document.getElementById('wl-title').value, author, creator: author,
               type: document.querySelector('input[name="wl-type"]:checked')?.value || 'book', isbn: pendingScanCode || '' };
    },
    describe: r => { const by = r.author || r.creator; return `“${r.title}”${by ? ` by ${by}` : ''}`; },
    open: id => { closeWishlistModal(); if (_wlHit && _wlHit.where === 'wishlist') openWishlistModal(id); else openEditModal(id); },
  },
  media: {
    note: 'm-dup', fields: ['m-title', 'm-year'],
    adding: () => mediaEditingId === null,
    draft: () => ({
      title: document.getElementById('m-title').value,
      year:  document.getElementById('m-year').value,
      type:  document.querySelector('input[name="m-type"]:checked')?.value || 'movie',
      tmdbId: pendingTmdb ? pendingTmdb.tmdbId : null,
    }),
    describe: m => `“${m.title}” (${m.type === 'tv' ? 'TV' : 'Movie'}${m.year ? ', ' + m.year : ''})`,
    open: id => { closeMediaModal(); openMediaModal(id); },
  },
  games: {
    note: 'g-dup', fields: ['g-title', 'g-year'],
    adding: () => gameEditingId === null,
    draft: () => ({ title: document.getElementById('g-title').value, year: document.getElementById('g-year').value }),
    describe: g => {
      const on = platformsOf(g).map(p => platformLabel(p.platform)).join(', ');
      return `“${g.title}”${on ? ` on ${on}` : ''}`;
    },
    // Another platform or edition belongs on the existing game, not a second card.
    extra: 'Another platform or edition? Add it as another copy.',
    open: id => { closeGameModal(); openGameModal(id); },
  },
};

const _dupAck = {};     // kind -> the match a Save has already warned about
let _wlHit = null;      // the wishlist form's current match: where it lives, for Open it

// The record `draft` duplicates, for a form: { rec, story?, where? }, or null.
// A book is also found inside a box set or anthology (findInAnthology); a
// wishlist book is checked against the library first, then the wishlist.
function locateDup(kind, draft) {
  if (kind === 'wishlist') {
    if ((draft.type || 'book') === 'book') {
      const lib = findDuplicate('books', draft);
      if (lib) return { rec: lib, where: 'library' };
      const inSet = findInAnthology(draft);
      if (inSet) return { rec: inSet.book, story: inSet.story, where: 'library' };
    }
    const w = findDuplicate('wishlist', draft, wishlistEditingId);
    return w ? { rec: w, where: 'wishlist' } : null;
  }
  const rec = findDuplicate(kind, draft);
  if (rec) return { rec };
  const inSet = kind === 'books' ? findInAnthology(draft) : null;
  return inSet ? { rec: inSet.book, story: inSet.story } : null;
}
const _dupTimer = {};

// Repaints the note for `kind` and returns the matching record, or null.
function paintDup(kind) {
  const f = DUP_FORMS[kind];
  const box = document.getElementById(f.note);
  if (!box) return null;
  const hit = f.adding() ? locateDup(kind, f.draft()) : null;
  const dup = hit && hit.rec;
  if (kind === 'wishlist') _wlHit = hit;
  if (!dup) {
    box.classList.remove('armed');
    _dupAck[kind] = undefined;          // a changed draft has to be confirmed afresh
    // Games: the same name from another year — a remake, or another copy?
    // Asked, never blocking.
    const twin = kind === 'games' && f.adding() ? findRemakeCandidate(f.draft()) : null;
    if (twin) {
      const name = `“${twin.title}” (${twin.year})`;
      box.hidden = false;
      box.innerHTML = _gameSeparateFrom === twin.id
        ? `<div>Will be saved as a separate game from ${esc(name)}.</div>`
        : `<div>Same title as ${esc(name)}. Separate game, or another copy?</div>
          <button type="button" class="btn btn-sm" onclick="markGameSeparate(${twin.id})">Separate game</button>
          <button type="button" class="btn btn-sm btn-primary" onclick="addAsAnotherCopy(${twin.id}, 'games')">Another copy</button>`;
      return null;
    }
    box.hidden = true;
    box.textContent = '';
    return null;
  }
  const t = idAsTime(dup.id);
  const when = t === null ? '' : `, added ${new Date(t).toLocaleDateString(undefined, { dateStyle: 'medium' })}`;
  const armed = _dupAck[kind] === dup.id;
  box.hidden = false;
  box.classList.toggle('armed', armed);
  box.innerHTML = `<div><strong>Already ${hit.where === 'wishlist' ? 'on your wishlist' : 'in your library'}:</strong> ${hit.story
      ? `${esc(`“${hit.story.title}”`)} is in ${esc(f.describe(dup))}`
      : esc(f.describe(dup))}${esc(when)}.</div>
    ${f.extra ? `<div class="dup-extra">${esc(f.extra)}</div>` : ''}
    ${armed ? '<div class="dup-armed">Tap Save again to add another copy anyway.</div>' : ''}
    <button type="button" class="btn btn-sm" onclick="openDuplicate('${kind}', ${dup.id})">Open it</button>
    ${kind === 'media' || kind === 'games' ? `<button type="button" class="btn btn-sm btn-primary" onclick="addAsAnotherCopy(${dup.id}, '${kind}')">Add as another copy</button>` : ''}`;
  return dup;
}

function paintDupSoon(kind) {
  clearTimeout(_dupTimer[kind]);
  _dupTimer[kind] = setTimeout(() => paintDup(kind), 150);
}

// True when Save should stop to warn. The second Save on the same match
// goes through.
function dupBlocksSave(kind) {
  // Save checks for itself, so a re-check still pending from the last
  // keystroke is cancelled: left to fire after the save, it would find the
  // record that was just added and flag the closed form as a duplicate of it.
  clearTimeout(_dupTimer[kind]);
  const dup = paintDup(kind);
  if (!dup || _dupAck[kind] === dup.id) return false;
  _dupAck[kind] = dup.id;
  paintDup(kind);                          // now with the "again" line
  document.getElementById(DUP_FORMS[kind].note)?.scrollIntoView({ block: 'center' });
  return true;
}

// Choosing the existing entry ends a wishlist move without going back to the
// wishlist: the item stays there, and the library entry opens where it lives.
function openDuplicate(kind, id) { _wishlistMove = null; DUP_FORMS[kind].open(id); }

function resetDup(kind) {
  _dupAck[kind] = undefined;
  if (kind === 'games') _gameSeparateFrom = null;
  clearTimeout(_dupTimer[kind]);
  paintDup(kind);
}

for (const [kind, f] of Object.entries(DUP_FORMS)) {
  for (const id of f.fields) document.getElementById(id)?.addEventListener('input', () => paintDupSoon(kind));
}
document.querySelectorAll('input[name="m-type"]').forEach(r =>
  r.addEventListener('change', () => paintDupSoon('media')));
document.querySelectorAll('input[name="wl-type"]').forEach(r =>
  r.addEventListener('change', () => paintDupSoon('wishlist')));


// ─── GAME AUTOFILL FROM A STORE LINK ──────────────────────────────────
// Every game database and storefront API — RAWG, IGDB, Giant Bomb, Steam's
// own store API — refuses cross-origin browser requests, so there is nothing
// to *ask*. What is left is what the link itself carries, which is more than
// nothing: Steam and Xbox URLs embed a title slug, Steam embeds an app id,
// and PlayStation product codes still say which console generation they are.
//
// Year and genre are genuinely not derivable this way. They stay manual until
// there is a proxy to ask a real database through (issue #32).

// Steam serves box art from a deterministic path that needs no API call, and
// an <img> is not subject to CORS at all — so this one field really can be
// filled from the id alone.
const STEAM_HEADER = id => `https://cdn.cloudflare.steamstatic.com/steam/apps/${id}/header.jpg`;

// A PlayStation product id reads <publisher>-<titleId>_<ver>-<sku>, e.g.
// UP2074-CUSA24024_00-HADES0000000000. The console lives in the *title id*,
// the middle segment — not at the front, which is the publisher.
//
//   NPUB/NPEB/BLUS/BLES/BCUS/BCES → PS3
//   PPSA                          → PS5 (native)
//   CUSA                          → PS4, and PS5 plays it too, so it cannot
//                                   decide between the two and says nothing
function psPlatformFromCode(productId) {
  const titleId = String(productId || '').toUpperCase().split('-')[1] || '';
  if (/^(NP[UEHJK][ABC]|BL[UE]S|BC[UE]S)/.test(titleId)) return 'ps3';
  if (/^PPSA/.test(titleId)) return 'ps5';
  return '';
}

// "Half_Life_2" -> "Half Life 2", "forza-horizon-5" -> "Forza Horizon 5".
// Lossy by construction: Steam strips apostrophes and punctuation out of its
// slugs, so this is a starting point to correct, not an authority.
function titleFromSlug(slug) {
  const words = decodeURIComponent(String(slug || ''))
    .replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!words) return '';
  return /[a-z]/.test(words) && words === words.toLowerCase()
    ? words.replace(/\b[a-z]/g, c => c.toUpperCase())   // an all-lowercase slug
    : words;                                            // already cased
}

// -> { platform, title, coverUrl, store } — every field optional.
function parseGameStoreLink(raw) {
  const url = safeUrl(raw);
  if (!url) return null;
  let u;
  try { u = new URL(url); } catch { return null; }

  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const segs = u.pathname.split('/').filter(Boolean);
  const scheme = u.protocol.slice(0, -1);

  // steam://store/<id>, steam://run/<id>
  if (scheme === 'steam') {
    const id = (segs[segs.length - 1] || u.host || '').match(/^\d+$/);
    return { store: 'Steam', storeKey: 'steam', platform: 'pc', title: '',
             coverUrl: id ? STEAM_HEADER(id[0]) : '' };
  }

  // store.steampowered.com/app/<id>/<Slug>/  — the slug is often absent
  if (host === 'steampowered.com' || host.endsWith('.steampowered.com')) {
    const i = segs.indexOf('app');
    const id = i !== -1 ? segs[i + 1] : null;
    return { store: 'Steam', storeKey: 'steam', platform: 'pc',
             title: i !== -1 ? titleFromSlug(segs[i + 2]) : '',
             coverUrl: /^\d+$/.test(id || '') ? STEAM_HEADER(id) : '' };
  }
  // s.team/a/<id> is Valve's shortener for the same page.
  if (host === 's.team' || host === 'steamcommunity.com') {
    const id = segs.find(s => /^\d+$/.test(s));
    return { store: 'Steam', storeKey: 'steam', platform: 'pc', title: '',
             coverUrl: id ? STEAM_HEADER(id) : '' };
  }

  // Other PC stores: the link names the store; the title is in the slug.
  const pcStore = (key, label, slugAfter) => {
    const i = slugAfter ? segs.indexOf(slugAfter) : -1;
    return { store: label, storeKey: key, platform: 'pc', title: i !== -1 ? titleFromSlug(segs[i + 1]) : '', coverUrl: '' };
  };
  const on = d => host === d || host.endsWith('.' + d);
  if (on('epicgames.com')) return pcStore('epic', 'Epic Games Store', 'p');
  if (on('ea.com') || on('origin.com')) return pcStore('ea', 'EA app', 'games');
  if (on('store.ubisoft.com') || on('ubisoft.com')) return pcStore('ubisoft', 'Ubisoft Connect', null);
  if (on('battle.net') || on('blizzard.com')) return pcStore('battlenet', 'Battle.net', 'product');
  if (on('robertsspaceindustries.com')) return pcStore('rsi', 'RSI', null);

  if (host === 'playstation.com' || host.endsWith('.playstation.com')
      || scheme === 'com.scee.psxandroid' || scheme === 'playstation') {
    const i = segs.indexOf('product');
    return { store: 'PlayStation', platform: i !== -1 ? psPlatformFromCode(segs[i + 1]) : '',
             title: '', coverUrl: '' };
  }

  if (host === 'xbox.com' || host.endsWith('.xbox.com')
      || host === 'microsoft.com' || host.endsWith('.microsoft.com')) {
    const i = segs.indexOf('store');
    // .../games/store/<slug>/<productId>
    const slug = i !== -1 && segs[i - 1] === 'games' ? segs[i + 1] : '';
    return { store: 'Xbox', platform: 'xbox', title: titleFromSlug(slug), coverUrl: '' };
  }

  return null;
}

// Only fill a field the user has left empty — a link should never overwrite
// something typed by hand.
function gameFillHint(msg) {
  const el = document.getElementById('g-fillHint');
  if (el) el.textContent = msg || '';
}

// An <img> load is the only way to ask whether Steam has art for an id
// without an API, and it is free of CORS. Resolves false rather than throwing.
function imageLoads(url, ms = 6000) {
  return new Promise(resolve => {
    const img = new Image();
    const done = ok => { clearTimeout(timer); img.onload = img.onerror = null; resolve(ok); };
    const timer = setTimeout(() => done(false), ms);
    img.onload  = () => done(img.naturalWidth > 0);
    img.onerror = () => done(false);
    img.src = url;
  });
}

let _gameFillTimer = null;
let _gameFillSeq = 0;

async function gameAutofillFromLinks() {
  const seq = ++_gameFillSeq;
  const links = readLinksField('g');
  let info = null;
  for (const l of links) { info = parseGameStoreLink(l); if (info) break; }
  if (!info) { gameFillHint(''); return; }

  const titleEl = document.getElementById('g-title');
  const coverEl = document.getElementById('g-coverUrl');
  const filled = [];

  if (info.title && titleEl && !titleEl.value.trim()) {
    titleEl.value = info.title;
    filled.push('title');
    paintDup('games');
  }
  // Adds to the list rather than replacing it: a Steam link on a game already
  // marked Xbox means both, which is exactly the case the list exists for.
  // A store link adds a copy there, or names the store of a PC copy without one.
  if (info.platform) {
    const bare = _gameCopies.find(c => c.platform === info.platform && (!info.storeKey || !c.store));
    if (info.storeKey && bare) { bare.store = info.storeKey; renderGameCopies(); filled.push('store'); }
    else if (!_gameCopies.some(c => c.platform === info.platform && (!info.storeKey || c.store === info.storeKey))) {
      addGameCopy({ platform: info.platform, ...(info.storeKey ? { store: info.storeKey } : {}) });
      filled.push('platform');
    }
  }

  if (info.coverUrl && coverEl && !coverEl.value.trim()) {
    gameFillHint(filled.length
      ? `Filled ${filled.join(' and ')} from the ${info.store} link — checking for cover art…`
      : `Checking ${info.store} for cover art…`);
    const ok = await imageLoads(info.coverUrl);
    if (seq !== _gameFillSeq) return;              // the field changed again
    if (ok && !coverEl.value.trim()) { coverEl.value = info.coverUrl; filled.push('cover'); }
  }
  if (seq !== _gameFillSeq) return;

  gameFillHint(filled.length
    ? `Filled ${filled.join(', ')} from the ${info.store} link. `
      + 'Year and genre are not in the link — no game database allows a browser to ask.'
    : `Recognised a ${info.store} link, but nothing left to fill in.`);
}

function gameAutofillSoon() {
  clearTimeout(_gameFillTimer);
  _gameFillTimer = setTimeout(gameAutofillFromLinks, 350);
}


// ─── GAME MODAL: DLC ─────────────────────────────────────────────────
// Working copy, like _gamePlatforms.
let _gameDlc = [];   // [{ name, owned }]

function setGameDlc(list) {
  _gameDlc = (Array.isArray(list) ? list : []).map(d => ({ name: d.name, owned: d.owned !== false, ...(d.via ? { via: d.via } : {}) }));
  const input = document.getElementById('g-dlc');
  if (input) input.value = '';
  dlcEditor.render();
}

// One row per add-on: its name, a chip that flips Owned/Wishlist, and ×.
const dlcEditor = createRowEditor({
  box: 'g-dlc-entries',
  rows: () => _gameDlc,
  label: d => d.name,
  labelClass: 'dlc-name',
  chips: d => [{ key: 'owned', text: d.owned ? '✓ Owned' : 'Wishlist', on: d.owned }],
  onChip: d => { d.owned = !d.owned; },
  onRemove: (d, i) => { _gameDlc.splice(i, 1); },
  // "Included in": the copy this add-on came with (a Gold or Complete Edition).
  extra: (d, i) => {
    const copies = _gameCopies.filter(c => c.platform);
    if (!copies.length) return '';
    return `<select class="plain dlc-via" data-extra-row="${i}" aria-label="${esc(d.name)} included in">
      <option value="">Bought separately</option>
      ${copies.map(c => `<option value="${esc(c.id)}"${d.via === c.id ? ' selected' : ''}>Included in: ${esc(gameCopyLine(c))}</option>`).join('')}</select>`;
  },
  onExtra: (d, v) => { if (v) { d.via = v; d.owned = true; } else delete d.via; dlcEditor.render(); },
});

// Trimmed, non-empty and not already listed (case-insensitively, the same fold
// the genre pills use). Returns whether a row was added.
function commitGameDlc() {
  const input = document.getElementById('g-dlc');
  const name = (input ? input.value : '').trim();
  if (input) input.value = '';
  if (!name || _gameDlc.some(d => textKey(d.name) === textKey(name))) return false;
  _gameDlc.push({ name, owned: true });
  dlcEditor.render();
  return true;
}

// Enter adds, rather than submitting or doing nothing — and a comma is a name
// character here ("Awakening, Part 2"), so unlike genres it is left alone.
function gameDlcKey(e) {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  commitGameDlc();
}

function hideGamePlatformError() {
  const el = document.getElementById('g-plat-error');
  if (el) el.style.display = 'none';
}

// ─── STAR RATING (game modal) ──────────────────────────────────────────
function setGameRating(val) {
  gameRating = (gameRating === val) ? 0 : val;
  updateGameStars(gameRating);
}

function updateGameStars(val) {
  document.querySelectorAll('#gameModal .star-btn').forEach(btn => {
    btn.classList.toggle('lit', parseInt(btn.dataset.val) <= val);
  });
}

function openGameModal(id) {
  if (id !== null && id !== undefined) {
    const g = videoGames.find(x => x.id === id);
    if (!g) return;
    gameEditingId = id;
    gameRating    = g.rating || 0;
    setEditHeader('gameModalTitle', 'Edit game', g.title);
    document.getElementById('g-title').value    = g.title || '';
    document.getElementById('g-year').value     = g.year  || '';
    setGenreValues('g-genre', g.genre);
    document.getElementById('g-notes').value    = g.notes || '';
    document.getElementById('g-coverUrl').value = g.coverUrl || '';
    paintCoverPreview('g-coverUrl');
    setLinksField('g', g.links);
    setGameDlc(g.dlc);
    setGameCopies(g.copies);
    fillSeriesForm('g', 'games', g);
    setRadio('g-status',   g.status   || 'want');
    updateGameStars(gameRating);
  } else {
    gameEditingId = null;
    gameRating    = 0;
    document.getElementById('gameModalTitle').textContent = 'Add game';
    ['g-title', 'g-year', 'g-notes', 'g-coverUrl'].forEach(fid => document.getElementById(fid).value = '');
    paintCoverPreview('g-coverUrl');
    setGenreValues('g-genre', []);
    setLinksField('g', []);
    updateGameStars(0);
    // No default platform: picking one is the point of the field, and a
    // pre-selected PS5 quietly mislabels anything saved without touching it.
    setGameDlc([]);
    setGameCopies([]);
    fillSeriesForm('g', 'games', null);
    setRadio('g-status',   'want');
  }
  hideGamePlatformError();
  gameFillHint('');
  document.getElementById('gameModal').classList.add('open');
  resetDup('games');
  // Only when adding: focusing on edit raises the phone keyboard over the
  // form the user opened in order to read it.
  if (gameEditingId === null) document.getElementById('g-title').focus();
}

function closeGameModal() {
  document.getElementById('gameModal').classList.remove('open');
  cancelWishlistMove();
}

function handleGameBackdrop(e) {
  if (e.target === document.getElementById('gameModal')) closeGameModal();
}

function saveGameItem() {
  const title = document.getElementById('g-title').value.trim();
  if (!title) { document.getElementById('g-title').focus(); return; }

  const year     = document.getElementById('g-year').value.trim();
  const genre    = getGenreValues('g-genre');
  const notes    = document.getElementById('g-notes').value.trim();
  const coverUrl = document.getElementById('g-coverUrl').value.trim();
  const links    = readLinksField('g');
  const copies = gameCopiesForSave();
  if (!copies.length) {
    document.getElementById('g-plat-error').style.display = 'block';
    document.getElementById('g-platform-group').scrollIntoView({ block: 'center' });
    return;
  }
  hideGamePlatformError();
  if (gameEditingId === null && _gameMergeInto === null && dupBlocksSave('games')) return;
  commitGameDlc();            // a name typed but not yet Entered still counts
  const dlc = _gameDlc.map(d => ({ name: d.name, owned: d.owned, ...(d.via ? { via: d.via } : {}) }));
  const status    = document.querySelector('input[name="g-status"]:checked')?.value || 'want';
  const { series, subseries, subsubseries } = readSeriesForm('g', 'games', gameEditingId);

  if (gameEditingId !== null) {
    const i = videoGames.findIndex(x => x.id === gameEditingId);
    if (i !== -1) {
      // platform/formats are spread in from the stored record when it predates
      // the list; normalizeVideoGame drops them once `platforms` is present.
      videoGames[i] = normalizeVideoGame({ ...videoGames[i], ...renamedBlurb(videoGames[i], title), title, copies, dlc, year, genre, status, notes, coverUrl, rating: gameRating, links, series, subseries, subsubseries });
    }
  } else {
    const draft = normalizeVideoGame({ id: newId(), title, copies, dlc, year, genre, status, notes, coverUrl, rating: gameRating, links, series, subseries, subsubseries });
    const into = _gameMergeInto === null ? -1 : videoGames.findIndex(x => x.id === _gameMergeInto);
    if (into !== -1) videoGames[into] = mergeRecords('games', videoGames[into], [draft]);
    else {
      const twin = _gameSeparateFrom === null ? -1 : videoGames.findIndex(x => x.id === _gameSeparateFrom);
      if (twin !== -1) {
        const mark = (r, id) => ({ ...r, notDuplicateOf: [...new Set([...(r.notDuplicateOf || []).map(Number), id])].sort((a, b) => a - b) });
        videoGames[twin] = mark(videoGames[twin], draft.id);
        videoGames.push(mark(draft, videoGames[twin].id));
      } else videoGames.push(draft);
    }
  }
  _gameMergeInto = null;
  _gameSeparateFrom = null;

  saveGames();
  if (gameEditingId === null) completeWishlistMove('games');
  closeGameModal();
  renderPage();
}

function deleteGameItem(id) {
  const g = videoGames.find(x => x.id === id);
  if (!g) return;
  if (!confirm(`Delete "${g.title}"?`)) return;
  rememberUndo('games', `Deleted “${g.title}”`, [id]);
  videoGames = videoGames.filter(x => x.id !== id);
  saveGames();
  renderPage();
  flashBanner(`Deleted “${g.title}”.`, true);
}


