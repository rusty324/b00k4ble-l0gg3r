// state.js — the four collections (books, mediaLibrary, videoGames,
// bookWishlist), their localStorage persistence, and the ghsync bridge.
// Split out of app.js. Depends on normalize.js/core.js (normalizeBook
// and friends), loaded just after it.

// ─── APPLICATION STATE ────────────────────────────────────────────────

// Books library
let books = JSON.parse(localStorage.getItem('myLibrary') || '[]').map(normalizeBook);

// Book filters / pagination
let filters = { format: newFacet(), status: newFacet(), genres: newFacet(), collection: newFacet() };   // collection: the phone Filters sheet (filters-sheet.js)
let currentPage = 1;
let editingId = null;
let currentRating = 0;
let searchTimer = null;
let viewMode = ['card', 'list', 'series'].includes(localStorage.getItem('viewMode')) ? localStorage.getItem('viewMode') : 'card';

// Performance caches
let _filteredCache = null;
let _filteredCacheKey = '';
let _booksMutation = 0;
let _statsRenderedAt = -1;   // _booksMutation value at last genre-filter render
const _coverCache = {};

// Tab state
let activeTab = localStorage.getItem('activeTab') || 'books';
// Migrate old tab IDs that no longer exist
if (!['books', 'media', 'wishlist', 'games', 'stats'].includes(activeTab)) activeTab = 'books';

// Last-used sort per library, kept on this device only (not synced). A saved
// value that no longer exists falls back to the default.
const SORT_PREF_KEY = 'sortPrefs';
function readSortPref(name, valid, fallback) {
  try { const v = (JSON.parse(localStorage.getItem(SORT_PREF_KEY)) || {})[name]; return valid.includes(v) ? v : fallback; }
  catch { return fallback; }
}
function saveSortPref(name, val) {
  try {
    const m = JSON.parse(localStorage.getItem(SORT_PREF_KEY)) || {};
    m[name] = val;
    localStorage.setItem(SORT_PREF_KEY, JSON.stringify(m));
  } catch { /* not remembered; fine */ }
}

// Book wishlist (combined: books, movies, TV — lightweight scratch-pad)
let bookWishlist = JSON.parse(localStorage.getItem('bookWishlist') || '[]')
  .map(normalizeWishlistItem);
let wishlistEditingId = null;
let wishlistFilters = { type: newFacet() };
let wishlistSort = readSortPref('wishlist', ['title-asc', 'title-desc', 'added-desc', 'added-asc', 'updated-desc'], 'title-asc');
let wishlistSearch = '';
let wishlistSearchTimer = null;

// Media library (movies + TV — all statuses)
let mediaLibrary = JSON.parse(localStorage.getItem('mediaLibrary') || '[]')
  .map(normalizeMediaItem);
let mediaEditingId = null;
let mediaRating = 0;
let mediaFilters = { type: newFacet(), status: newFacet(), format: newFacet(), genres: newFacet() };
let mediaSort = readSortPref('media', ['added-desc', 'added-asc', 'title-asc', 'title-desc', 'rating-desc', 'copies-desc', 'updated-desc'], 'added-desc');
let mediaSearch = '';
let mediaSearchTimer = null;

// Video game library (all platforms and statuses)
let videoGames = JSON.parse(localStorage.getItem('videoGames') || '[]')
  .map(normalizeVideoGame);
let gameEditingId = null;
let gameRating = 0;
let gameFilters = { platform: newFacet(), store: newFacet(), status: newFacet(), format: newFacet(), genres: newFacet() };
let gameSort = readSortPref('games', ['added-desc', 'added-asc', 'title-asc', 'title-desc', 'rating-desc', 'copies-desc', 'updated-desc'], 'added-desc');
let gameSearch = '';
let gameSearchTimer = null;


// ─── PERSISTENCE ──────────────────────────────────────────────────────

// _searchStr is recomputed by normalizeBook() on every load; persisting it
// adds ~25% to every localStorage write and export for no benefit.
const stripSearchStr = (k, v) => k === '_searchStr' ? undefined : v;

// ─── LAST UPDATED ─────────────────────────────────────────────────────
// One timestamp per tab, kept apart from the records. It is when this
// device's copy of the tab last changed — an edit made here, or a change
// pulled in from the data repo — which is also what "Last Updated on" in an
// export means. Records carry no such field: a deletion leaves nothing behind
// to stamp, and a per-record field would add a key to every entry in the repo.
//
// It is deliberately NOT bumped by saveLocal()/saveSoon(): background cover
// discovery goes through those, and finding artwork is not the user changing
// their library.
const UPDATED_KEY = 'lastUpdated';

function readUpdatedMap() {
  try { return JSON.parse(localStorage.getItem(UPDATED_KEY)) || {}; }
  catch { return {}; }
}

function touchTab(collection) {
  const map = readUpdatedMap();
  map[collection] = Date.now();
  try { localStorage.setItem(UPDATED_KEY, JSON.stringify(map)); } catch { /* quota: the date is cosmetic */ }
  paintUpdatedNote();
}

// Ids are Date.now() stamps for anything created here, but an imported record
// can carry any number (1, 2, 3…). Only a value that is plausibly a time
// counts: after 2001-09-09 (1e12 ms) and not in the future.
const idAsTime = id => (Number.isFinite(id) && id >= 1e12 && id <= Date.now() + 864e5) ? id : null;

// The stored stamp; failing that, the newest entry's creation time, which is a
// true lower bound on when the tab last changed — so a library last touched
// before this existed still shows something honest rather than nothing. Null
// for an empty tab, or one whose ids carry no time at all.
function tabUpdatedAt(collection) {
  const stored = readUpdatedMap()[collection];
  if (Number.isFinite(stored)) return stored;
  const records = { books, media: mediaLibrary, wishlist: bookWishlist, games: videoGames }[collection] || [];
  let newest = null;
  for (const r of records) {
    const t = idAsTime(r.id);
    if (t !== null && (newest === null || t > newest)) newest = t;
  }
  return newest;
}

function formatUpdated(ms) {
  return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

// One note, under the tab bar, repainted on a tab switch and on every stamp.
// It sits outside every tab's own render target, so a re-render never has to
// know about it.
function paintUpdatedNote() {
  const el = document.getElementById('updatedNote');
  if (!el) return;
  const ms = tabUpdatedAt(activeTab);
  el.textContent = ms === null ? '' : `Last updated ${formatUpdated(ms)}`;
  el.title = ms === null ? '' : new Date(ms).toISOString();
}

// ─── DELETIONS (tombstones) ───────────────────────────────────────────
// A deleted record has to leave something behind, or sync brings it back: a
// merge keeps any record that exists on only one side, so another device's
// stale copy — or a remote that changed while this delete was being pushed —
// would resurrect it. A tombstone `{ id, deleted: true, deletedAt }` travels
// in the synced file instead, and wins over a live copy of the same id in
// every merge (ghsync/store.js mergeRemote).
//
// Tombstones never enter the app's own arrays, so nothing that renders,
// counts, filters or exports a collection ever sees one. They live under
// their own key, are added to what is pushed (syncSnapshot), and are applied
// and filtered out of what arrives (applySyncedData).
//
// Deletions are noticed at the save choke points, by which ids have gone
// since the last save, rather than at each delete button — so every path
// that removes a record (delete, scan undo, bulk delete, moving a wishlist
// item into the library) is covered without having to remember it.
const TOMB_KEY = 'tombstones';
const TOMB_TTL = 365 * 864e5;   // a device offline for a year can resurrect; accepted

function readTombs() {
  try { return JSON.parse(localStorage.getItem(TOMB_KEY)) || {}; } catch { return {}; }
}
function writeTombs(t) {
  try { localStorage.setItem(TOMB_KEY, JSON.stringify(t)); } catch { /* quota: worst case is a resurrection */ }
}
const collectionArray = c =>
  ({ books, media: mediaLibrary, wishlist: bookWishlist, games: videoGames })[c] || [];

// Ids each collection held at its last save or sync, to tell what was deleted.
const _knownIds = {};
['books', 'media', 'wishlist', 'games'].forEach(c => {
  _knownIds[c] = new Set(collectionArray(c).map(r => r.id));
});

// ─── STALE MEMORY (another tab, or a page that was suspended) ─────────
// localStorage is shared by every tab and Home Screen instance of this
// origin, but each page holds its own copy in memory. A page left open (or
// suspended in the background) while another one refreshed from the data repo
// kept the old library in memory; its next save then wrote that old library
// back to storage AND pushed it, checked against the sha the other page had
// just stored — so GitHub saw nothing wrong and the repo shrank to the old
// size. Before any save, memory is therefore reconciled with storage, by id,
// against what this page last read or wrote:
//   - a record this page added, changed or removed since then is this page's;
//   - any other record is storage's (so another page's additions arrive, and
//     its removals are honoured).
const _base = {};   // collection -> { raw: the storage string last read/written, sers: Map id -> record JSON then }
const _serOf = (collection, r) => JSON.stringify(r, SYNC_COLLECTIONS[collection].replacer);

function markSynced(collection, sers) {
  _base[collection].sers = sers || new Map(collectionArray(collection).map(r => [r.id, _serOf(collection, r)]));
}

// ─── FIELD EDIT TIMES (stamps) ────────────────────────────────────────
// When was each field of a record last edited on any device. Sync merges two
// copies of one record field by field with these (ghsync/store.js
// mergeFields): the later stamp has the field. Without them a merge could
// only pick a whole record, so a device holding an old copy reverted edits
// made elsewhere, and two devices editing different fields of one record lost
// one of the two edits.
//
// Like tombstones they stay out of the app's own arrays: kept under their own
// key as { collection: { id: { field: ms } } }, added to what is pushed as the
// record's `_ts` (syncSnapshot), and taken back out of what arrives
// (applySyncedData). Only fields actually edited are stamped, so the repo
// grows by a few numbers per edited record, and records last changed before
// stamps existed carry none: they merge exactly as they did before.
//
// Stamped at the save choke points by comparing each record with what this
// page last saved or synced (_base) — every edit path is covered without each
// remembering to do it — and never for background cover or blurb discovery,
// which is derived data any device finds for itself.
const STAMP_KEY = 'fieldStamps';
function readStamps() {
  try { return JSON.parse(localStorage.getItem(STAMP_KEY)) || {}; } catch { return {}; }
}
let _stampsVersion = 0;   // part of render()'s filter-cache key: stamps order "Recently updated"
function writeStamps(st) {
  _stampsVersion++;
  try { localStorage.setItem(STAMP_KEY, JSON.stringify(st)); } catch { /* quota: worst case is the old whole-record merge */ }
}
const stampsFor = collection => readStamps()[collection] || {};

// Fields whose JSON differs between two plain records.
function changedKeys(a, b) {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter(k => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}

// Stamp the fields this page changed since its last save or sync.
// -> the new serializations, for markSynced() to reuse.
function stampChanges(collection) {
  const was = _base[collection].sers;
  const sers = new Map();
  let st = null;
  const now = Date.now();
  for (const r of collectionArray(collection)) {
    const ser = _serOf(collection, r);
    sers.set(r.id, ser);
    const before = was && was.get(r.id);
    // A record new here needs none: no other device has a copy to merge with.
    if (before === undefined || before === ser) continue;
    const fields = changedKeys(JSON.parse(before), JSON.parse(ser));
    if (!fields.length) continue;     // key order only
    st = st || readStamps();
    const rec = ((st[collection] ||= {})[r.id] ||= {});
    // Never earlier than a stamp it replaces: a device whose clock runs
    // behind another's would otherwise lose its newer edit to the older one.
    for (const f of fields) rec[f] = Math.max(now, (rec[f] || 0) + 1);
  }
  if (st) writeStamps(st);
  return sers;
}

// When each record last changed, for the "Recently updated" sort: its newest
// field stamp (an edit here or on any device, never cover/blurb discovery and
// never a sync that merely agrees), else when it was added (its id, when that
// is a time), else when a deletion of it was undone. A record last edited
// before stamps existed has only its creation time, which is a true lower
// bound. 0 when none of these is known: those sort last.
// -> a function of a record; read once per sort, not per comparison.
function updatedAtOf(collection) {
  const st = stampsFor(collection), rs = restoredFor(collection);
  return r => {
    let t = idAsTime(r.id) || 0;
    const ts = st[r.id];
    // Arranging a series' reading order moves every book in it: not an edit of each.
    // Nor is a bulk fill (saveQuietly): its fields carry a matching "~field" stamp.
    if (ts) for (const [f, v] of Object.entries(ts)) {
      if (!Number.isFinite(v) || v <= t || READING_ORDER_FIELDS.includes(f) || f[0] === QUIET_MARK || ts[QUIET_MARK + f] === v) continue;
      t = v;
    }
    const back = rs[r.id];
    if (Number.isFinite(back) && back > t) t = back;
    return t;
  };
}
// Newest change first; among equals (or none known), newest added first.
function byUpdated(collection) {
  const at = updatedAtOf(collection), memo = new Map();
  const get = r => { let v = memo.get(r); if (v === undefined) memo.set(r, v = at(r)); return v; };
  return (a, b) => (get(b) - get(a)) || (b.id - a.id);
}

// Fold stamps that arrived with records into this device's, keeping the later.
function absorbStamps(collection, records) {
  let st = null;
  for (const r of records) {
    const ts = r && !r.deleted && r._ts;
    if (!ts || typeof ts !== 'object') continue;
    st = st || readStamps();
    const map = (st[collection] ||= {});
    const rec = map[r.id] || {};
    let changed = !map[r.id];
    for (const [f, t] of Object.entries(ts)) if (Number.isFinite(t) && !(rec[f] >= t)) { rec[f] = t; changed = true; }
    if (changed) map[r.id] = rec;
  }
  if (st) writeStamps(st);
}
for (const c of ['books', 'media', 'wishlist', 'games']) {
  _base[c] = { raw: null, sers: null };
}
// Called once SYNC_COLLECTIONS exists (end of this file).
function initBase() {
  for (const c of Object.keys(SYNC_COLLECTIONS)) {
    _base[c].raw = localStorage.getItem(SYNC_COLLECTIONS[c].key);
    markSynced(c);
  }
}

function assignCollection(collection, next) {
  switch (collection) {
    case 'books':
      books = next;
      // render()'s filter cache is keyed partly on this counter.
      _booksMutation++;
      _filteredCache = null;
      break;
    case 'media':    mediaLibrary = next; break;
    case 'wishlist': bookWishlist = next; break;
    case 'games':    videoGames   = next; break;
  }
}

// -> true when memory changed because storage had moved on.
function reconcileWithStorage(collection) {
  const spec = SYNC_COLLECTIONS[collection];
  const base = _base[collection];
  const raw = localStorage.getItem(spec.key);
  if (raw == null || raw === base.raw) return false;
  let theirs;
  try { theirs = JSON.parse(raw); } catch { return false; }
  if (!Array.isArray(theirs)) return false;

  const mine = collectionArray(collection);
  const M = new Map(mine.map(r => [r.id, r]));
  const T = new Map(theirs.map(r => [r.id, r]));
  const out = [];
  const droppedByThem = [];
  const keepBase = new Map();   // id -> what this page's own edits are still measured against
  for (const id of new Set([...T.keys(), ...M.keys(), ...base.sers.keys()])) {
    const m = M.get(id), t = T.get(id), was = base.sers.get(id);
    const iChanged = m ? was !== _serOf(collection, m) : was !== undefined;
    if (iChanged) {
      if (!m) continue;
      if (!t || was === undefined) { out.push(m); if (was !== undefined) keepBase.set(id, was); continue; }
      // Both pages have it, and this one changed it: field by field, a field
      // this page changed is this page's and every other field is theirs —
      // so two pages editing different fields of one record keep both edits.
      const b0 = JSON.parse(was), mine = JSON.parse(_serOf(collection, m)), theirs = JSON.parse(_serOf(collection, spec.normalize(t)));
      const merged = {}, nextBase = {};
      for (const k of new Set([...Object.keys(mine), ...Object.keys(theirs), ...Object.keys(b0)])) {
        const mineChanged = JSON.stringify(mine[k]) !== JSON.stringify(b0[k]);
        const src = mineChanged ? mine : theirs;
        if (k in src) merged[k] = src[k];
        const bsrc = mineChanged ? b0 : theirs;
        if (k in bsrc) nextBase[k] = bsrc[k];
      }
      out.push(changedKeys(merged, mine).length ? spec.normalize(merged) : m);
      keepBase.set(id, JSON.stringify(nextBase));
      continue;
    }
    if (t) out.push(spec.normalize(t));
    else if (was !== undefined) droppedByThem.push(id);
  }
  // Their order first, then what only this page has: the order is not theirs
  // to dictate for records they never saw, and sorting happens at render.
  const order = new Map([...T.keys()].map((id, i) => [id, i]));
  out.sort((a, b) => (order.has(a.id) ? order.get(a.id) : 1e9) - (order.has(b.id) ? order.get(b.id) : 1e9));

  const before = JSON.stringify(mine, spec.replacer);
  assignCollection(collection, out);
  // Records another page removed are gone, not deleted here; ones it added
  // are known. What this page itself removed stays "known" so it is noticed.
  const known = _knownIds[collection];
  for (const id of droppedByThem) known.delete(id);
  for (const r of out) known.add(r.id);
  base.raw = raw;
  markSynced(collection);
  // This page's own edits are not saved yet: keep measuring them against what
  // they changed, so the save that follows stamps them (stampChanges).
  for (const [id, ser] of keepBase) base.sers.set(id, ser);
  return JSON.stringify(out, spec.replacer) !== before;
}

// Follow another page's changes as they happen, and on coming back to the
// front (a suspended page gets no storage events), so what is on screen is
// what is stored. A page's own edits are never lost to this: they are in
// memory and are merged by id, as above.
function followStorage() {
  let moved = false;
  for (const c of Object.keys(SYNC_COLLECTIONS)) if (reconcileWithStorage(c)) moved = true;
  if (moved && typeof renderPage === 'function') renderPage();
}
window.addEventListener('storage', e => {
  if (e.storageArea === localStorage && Object.values(SYNC_COLLECTIONS).some(s => s.key === e.key)) followStorage();
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') followStorage(); });

function noteDeletions(collection) {
  const now = new Set(collectionArray(collection).map(r => r.id));
  const gone = [..._knownIds[collection]].filter(id => !now.has(id));
  _knownIds[collection] = now;
  if (!gone.length) return;
  const t = readTombs();
  const map = t[collection] || (t[collection] = {});
  const at = Date.now();
  for (const id of gone) map[id] = at;
  writeTombs(pruneTombs(t));
  const rs = readRestored();
  if (rs[collection] && gone.some(id => id in rs[collection])) {
    for (const id of gone) delete rs[collection][id];
    writeRestored(rs);
  }
}

function pruneTombs(t) {
  const cutoff = Date.now() - TOMB_TTL;
  for (const c of Object.keys(t))
    for (const [id, at] of Object.entries(t[c])) if (!(at > cutoff)) delete t[c][id];
  return t;
}

const tombsFor = collection => readTombs()[collection] || {};

// ─── RESTORED (undo) ──────────────────────────────────────────────────
// A tombstone always beats a live copy of its id, so an undone deletion has to
// say that it came later: the record travels with `restoredAt`, and beats a
// tombstone older than that (ghsync/store.js mergeRemote). A later delete
// writes a newer tombstone, which wins again.
const RESTORED_KEY = 'restored';
function readRestored() {
  try { return JSON.parse(localStorage.getItem(RESTORED_KEY)) || {}; } catch { return {}; }
}
const restoredFor = collection => readRestored()[collection] || {};
function writeRestored(r) {
  _stampsVersion++;   // a restore counts as a change for "Recently updated"
  const cutoff = Date.now() - TOMB_TTL;
  for (const c of Object.keys(r)) for (const [id, at] of Object.entries(r[c])) if (!(at > cutoff)) delete r[c][id];
  try { localStorage.setItem(RESTORED_KEY, JSON.stringify(r)); } catch { /* quota: worst case is the deletion winning */ }
}
// This device brings these ids back.
function markRestored(collection, ids) {
  forgetTombs(collection, ids);
  const r = readRestored();
  const map = r[collection] || (r[collection] = {});
  const at = Date.now();
  for (const id of ids) map[id] = at;
  writeRestored(r);
}

// What a push carries for deletions.
// Forget this device's deletions of these ids — when the user has chosen to
// keep them after all (the first-sync resolver). Otherwise the tombstones
// go on hiding the very records that were chosen.
function forgetTombs(collection, ids) {
  const t = readTombs();
  const map = t[collection];
  if (!map) return;
  let changed = false;
  for (const id of ids) if (id in map) { delete map[id]; changed = true; }
  if (changed) writeTombs(t);
}

function tombRecords(collection) {
  return Object.entries(tombsFor(collection)).map(([id, at]) => ({ id: Number(id), deleted: true, deletedAt: at }));
}

// Every write of a collection to this browser goes through here. A full
// localStorage used to throw out of save() halfway — the edit stayed on
// screen, was never stored, and was gone after a reload with no word said.
// Now it says so, and the save carries on to the sync push, which still has
// the records in memory to send.
function storeLocal(key, json) {
  try {
    localStorage.setItem(key, json);
    for (const c of Object.keys(SYNC_COLLECTIONS)) if (SYNC_COLLECTIONS[c].key === key) _base[c].raw = json;
    return true;
  } catch (e) {
    const b = document.getElementById('statusBanner');
    if (b) {
      b.textContent = 'Browser storage is full — this change is NOT saved on this device. Remove some large cover images, or export your library, then try again.';
      b.classList.add('banner-error', 'visible');
      clearTimeout(storeLocal._t);
      storeLocal._t = setTimeout(() => b.classList.remove('visible'), 12000);
    }
    console.error('[storage] could not save', key, e);
    return false;
  }
}

// The local half of a save, without the trip out to the data repo.
// `stamp` is a user's edit (save()); cover and blurb discovery leave it off.
function saveLocal(stamp) {
  reconcileWithStorage('books');
  _booksMutation++;
  const sers = stamp === true ? stampChanges('books') : null;
  storeLocal('myLibrary', JSON.stringify(books, stripSearchStr));
  markSynced('books', sers);
}

// A bulk fill the user asked for but did not type, one record at a time (the
// first-published year tool, year-fill.js): saved, stamped and pushed like any
// edit — one save, one push — but kept out of "Recently updated". Each field it
// set gets a twin stamp "~field" of the same time, which travels with `_ts` to
// other devices (store.js keeps every stamp key, merging by the later), so they
// read it the same way. A later edit of the field stamps it anew, and then it
// counts again.
const QUIET_MARK = '~';
function saveQuietly(ids, field) {
  saveLocal(true);
  const st = readStamps(), map = st.books || {};
  let marked = false;
  for (const id of ids) {
    const rec = map[id];
    if (rec && Number.isFinite(rec[field])) { rec[QUIET_MARK + field] = rec[field]; marked = true; }
  }
  if (marked) writeStamps(st);
  noteDeletions('books');
  touchTab('books');
  syncPush('books');
}

function save() {
  saveLocal(true);
  noteDeletions('books');
  touchTab('books');
  syncPush('books');
}

// Debounced save for background cover discovery — each save serializes the
// whole library, so coalesce the burst of writes while scrolling a page of
// uncached covers into one.
//
// Local only, deliberately: a discovered cover is derived data that any
// device can find again for itself, and scrolling a few screens would
// otherwise spend a run of GitHub commits on artwork. The next real edit
// carries whatever has been found up with everything else.
let _coverSaveTimer = null;
function saveSoon() {
  clearTimeout(_coverSaveTimer);
  _coverSaveTimer = setTimeout(saveLocal, 1000);
}

function saveWishlist() {
  reconcileWithStorage('wishlist');
  const sers = stampChanges('wishlist');
  storeLocal('bookWishlist', JSON.stringify(bookWishlist));
  markSynced('wishlist', sers);
  noteDeletions('wishlist');
  touchTab('wishlist');
  syncPush('wishlist');
}

function saveMedia() {
  reconcileWithStorage('media');
  const sers = stampChanges('media');
  storeLocal('mediaLibrary', JSON.stringify(mediaLibrary));
  markSynced('media', sers);
  noteDeletions('media');
  touchTab('media');
  syncPush('media');
}

function saveGames() {
  reconcileWithStorage('games');
  const sers = stampChanges('games');
  storeLocal('videoGames', JSON.stringify(videoGames));
  markSynced('games', sers);
  noteDeletions('games');
  touchTab('games');
  syncPush('games');
}


// ─── SYNC BRIDGE ──────────────────────────────────────────────────────
// ghsync is an ES module; this file is a classic script, because every
// inline onclick= in index.html resolves against the global scope. So the
// two talk through globals rather than imports: sync.js sets window.ghPush,
// and calls the two functions below. With sync.js absent or sync
// unconfigured, all of this is inert and the app stays exactly local.

// Records as they should reach the repo — _searchStr is derived on load and
// would only bloat the file, so it is stripped with the same replacer the
// localStorage write and the export already use.
function syncSnapshot(collection) {
  let records;
  switch (collection) {
    case 'books':    records = JSON.parse(JSON.stringify(books, stripSearchStr)); break;
    case 'media':    records = mediaLibrary; break;
    case 'wishlist': records = bookWishlist; break;
    case 'games':    records = videoGames; break;
    default:         return null;
  }
  const restored = restoredFor(collection);
  if (Object.keys(restored).length) records = records.map(r => restored[r.id] ? { ...r, restoredAt: restored[r.id] } : r);
  const stamps = stampsFor(collection);
  if (Object.keys(stamps).length) records = records.map(r => stamps[r.id] ? { ...r, _ts: stamps[r.id] } : r);
  const tombs = tombRecords(collection);
  return tombs.length ? [...records, ...tombs] : records;
}

function syncPush(collection) {
  if (window.ghPush) window.ghPush(collection, syncSnapshot(collection));
}

// Where each collection lives locally, and how a raw record becomes one.
const SYNC_COLLECTIONS = {
  books:    { key: 'myLibrary',    normalize: b => normalizeBook(b),         replacer: stripSearchStr },
  media:    { key: 'mediaLibrary', normalize: m => normalizeMediaItem(m) },
  wishlist: { key: 'bookWishlist', normalize: w => normalizeWishlistItem(w) },
  games:    { key: 'videoGames',   normalize: g => normalizeVideoGame(g) },
};

// Called by sync.js when records arrive from the data repo — a background
// refresh, or another tab. Writes through to this app's own storage rather
// than going back out through save(), which would bounce straight back to
// ghsync as a fresh push.
//
// Returns whether anything actually moved. The normalizers are idempotent, so
// re-serializing and comparing is a sound test, and it is what stops a repo
// that agrees with us from costing a full re-render.
function applySyncedData(collection, records) {
  if (!Array.isArray(records)) return false;
  const spec = SYNC_COLLECTIONS[collection];
  if (!spec) return false;

  // Deletions made elsewhere: remember them (newest wins), and drop every
  // tombstoned id from what is applied — including a live copy a stale
  // device still sends.
  //
  // Undone deletions come the other way: a live record carrying `restoredAt`
  // later than the tombstone this device holds lifts that tombstone, and a
  // tombstone older than this device's own restore is ignored.
  const restored = restoredFor(collection);
  const lifts = records.filter(r => r && !r.deleted && r.restoredAt);
  if (lifts.length) {
    const t = readTombs();
    const map = t[collection] || {};
    const rs = readRestored();
    const rmap = rs[collection] || (rs[collection] = {});
    let tChanged = false;
    for (const r of lifts) {
      if (map[r.id] && r.restoredAt > map[r.id]) { delete map[r.id]; tChanged = true; }
      if (!(rmap[r.id] >= r.restoredAt)) rmap[r.id] = r.restoredAt;
    }
    if (tChanged) writeTombs(t);
    writeRestored(rs);
  }
  const incoming = records.filter(r => r && r.deleted && !(restored[r.id] > r.deletedAt));
  if (incoming.length) {
    const t = readTombs();
    const map = t[collection] || (t[collection] = {});
    for (const r of incoming) if (!(map[r.id] >= r.deletedAt)) map[r.id] = r.deletedAt || Date.now();
    writeTombs(pruneTombs(t));
  }
  absorbStamps(collection, records);
  const tombs = tombsFor(collection);
  const next = records.filter(r => r && !r.deleted && !tombs[r.id]).map(r => {
    if (!('restoredAt' in r) && !('_ts' in r)) return spec.normalize(r);
    const { restoredAt, _ts, ...rest } = r;
    return spec.normalize(rest);
  });
  const json = JSON.stringify(next, spec.replacer);
  const stored = localStorage.getItem(spec.key);

  // Compared against memory, not storage: after a normalizer change the stored
  // string is still the old shape while memory is already migrated, so a repo
  // that merely agrees with us would otherwise read as "changed" and move the
  // date. Only a real difference in the records counts.
  const current = { books, media: mediaLibrary, wishlist: bookWishlist, games: videoGames }[collection];
  const reallyChanged = JSON.stringify(current, spec.replacer) !== json;
  // Storage can already hold these records while memory does not: a stale
  // page whose storage another page brought up to date. Memory still has to
  // take them, or the page keeps showing (and later sending) its old copy.
  if (json === stored && !reallyChanged) return false;

  if (json !== stored) storeLocal(spec.key, json);

  assignCollection(collection, next);
  markSynced(collection);
  _knownIds[collection] = new Set(next.map(r => r.id));   // a remote removal is not a local delete
  if (reallyChanged && json !== stored) touchTab(collection);
  return true;
}

initBase();
