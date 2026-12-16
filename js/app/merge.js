// merge.js — several records of the same title folded into one (Books,
// Movies & TV and Games). Used by Find duplicates → Merge and by the add forms' "Add as
// another copy". The survivor keeps its fields; the others add their copies
// and fill its blanks. The merged-away records are then deleted by the
// caller, which leaves tombstones so other devices drop them too.

// Most advanced first; anything unlisted counts as least.
const STATUS_RANK = {
  books: ['read', 'reading', 'want', 'not-interested'],
  media: ['watched', 'want', 'not-interested'],
  games: ['completed', 'playing', 'on-hold', 'want', 'not-interested'],
};
const statusRank = (kind, st) => { const i = STATUS_RANK[kind].indexOf(st); return i === -1 ? 99 : i; };

// The record with the most filled-in fields; a tie goes to the oldest.
function mergeSurvivor(recs) {
  const filled = r => Object.values(r).filter(v => v != null && v !== '' && v !== 0 && !(Array.isArray(v) && !v.length)).length;
  return [...recs].sort((a, b) => filled(b) - filled(a) || a.id - b.id)[0];
}

// Two copies that say the same thing: one is enough.
const copyKey = (kind, c) => kind === 'books'
  ? [c.format, c.isbn || '', c.asin || '', c.edition || '', c.set || ''].map(textKey).join('|')
  : [c.format, kind === 'games' ? c.platform : '', c.store || '', c.edition || '', c.set || ''].map(textKey).join('|');

// Two e-book (or two audiobook) copies that carry the same ISBN or ASIN, and
// no different one, are the same edition however their other fields read:
// they become one copy. A print copy is never folded this way — two print
// copies of one ISBN can both be on the shelf.
const DIGITAL_FORMATS = new Set(['ebook', 'audio']);
function sameDigitalCopy(a, b) {
  if (a.format !== b.format || !DIGITAL_FORMATS.has(a.format)) return false;
  const ia = cleanIsbn(a.isbn), ib = cleanIsbn(b.isbn), sa = cleanAsin(a.asin), sb = cleanAsin(b.asin);
  if ((ia && ib && ia !== ib) || (sa && sb && sa !== sb)) return false;
  return (!!ia && ia === ib) || (!!sa && sa === sb);
}
// The kept copy takes the other's fields where it has none.
function fillCopyBlanks(into, from) {
  for (const [k, v] of Object.entries(from)) if (k !== 'id' && v != null && v !== '' && (into[k] == null || into[k] === '')) into[k] = v;
}

// Editions that read like a set ("… Collection"): offered to the user as a set.
const SET_WORD_RE = new RegExp(`\\b(?:${SET_WORDS.map(w => w.replace(/ /g, '\\s+')).join('|')})\\b`, 'i');
function setLikeEditions(recs) {
  return [...new Set(recs.flatMap(r => (r.copies || []).map(c => c.edition).filter(e => e && SET_WORD_RE.test(e))))];
}

// Book fields merged by their own rule, not "fill the survivor's blanks".
const BOOK_OWN_FIELDS = new Set(['id', 'copies', 'notes', 'genre', 'links', 'notDuplicateOf', '_searchStr', 'status', 'rating', 'title', 'author', 'stories']);

// opts.asSets: edition texts to move to `set`. opts.title / opts.author: the
// wording to keep where the entries spelled them differently.
function mergeRecords(kind, target, sources, opts = {}) {
  const normalize = { games: normalizeVideoGame, books: normalizeBook }[kind] || normalizeMediaItem;
  const asSets = new Set((opts.asSets || []).map(textKey));
  const out = { ...target };
  const copies = [], keys = new Set(), ids = new Set(), remap = new Map();
  const notes = [], genre = [], links = [], dlc = [];
  const notDup = new Set();
  for (const r of [target, ...sources]) {
    // A game's own title can name its edition: copies without one take it.
    const titled = kind === 'games' ? splitEdition(r.title).edition : '';
    for (const c0 of r.copies || []) {
      let c = { ...c0 };
      if (titled && !c.edition) c.edition = titled;
      if (c.edition && asSets.has(textKey(c.edition))) { c.set = c.set || c.edition; delete c.edition; }
      const k = copyKey(kind, c);
      if (keys.has(k)) { remap.set(`${r.id}:${c0.id}`, copies.find(x => copyKey(kind, x) === k).id); continue; }
      const same = kind === 'books' && copies.find(x => sameDigitalCopy(x, c));
      if (same) { fillCopyBlanks(same, c); remap.set(`${r.id}:${c0.id}`, same.id); continue; }
      keys.add(k);
      const id = !c.id || ids.has(c.id) ? newCopyId() : c.id;
      ids.add(id); remap.set(`${r.id}:${c0.id}`, id);
      copies.push({ ...c, id });
    }
    if (r === target) continue;
    if (kind === 'books') {
      // Series, number, cover, blurb, finished date…: the survivor's, else the first given.
      for (const [k, v] of Object.entries(r)) {
        if (BOOK_OWN_FIELDS.has(k) || v == null || v === '' || (Array.isArray(v) && !v.length)) continue;
        if (out[k] == null || out[k] === '' || (Array.isArray(out[k]) && !out[k].length)) out[k] = v;
      }
    }
    for (const k of ['year', 'posterUrl', 'coverUrl', 'tmdbId', 'blurb', 'series', 'subseries', 'subsubseries']) if ((out[k] == null || out[k] === '') && r[k] != null && r[k] !== '') out[k] = r[k];
    if ((r.seasonCount || 0) > (out.seasonCount || 0)) out.seasonCount = r.seasonCount;
    if ((r.rating || 0) > (out.rating || 0)) out.rating = r.rating;
    if (statusRank(kind, r.status) < statusRank(kind, out.status)) out.status = r.status;
  }
  for (const r of [target, ...sources]) {
    const n = String(r.notes || '').trim();
    if (n && !notes.includes(n)) notes.push(n);
    for (const g of r.genre || []) if (!genre.some(x => textKey(x) === textKey(g))) genre.push(g);
    for (const l of r.links || []) if (!links.some(x => (x.url || x) === (l.url || l))) links.push(l);
    for (const d of r.dlc || []) {
      const via = d.via ? remap.get(`${r.id}:${d.via}`) : '';
      const have = dlc.find(x => textKey(x.name) === textKey(d.name));
      if (!have) dlc.push({ name: d.name, owned: d.owned !== false, ...(via ? { via } : {}) });
      else { have.owned = have.owned || d.owned !== false; if (!have.via && via) have.via = via; }
    }
    (r.notDuplicateOf || []).forEach(id => notDup.add(Number(id)));
  }
  [target, ...sources].forEach(r => notDup.delete(r.id));
  if (kind === 'books') {
    // An anthology's contents: every story once, in the order met — read or a
    // whole book if any copy of it said so.
    const seen = new Map();
    for (const st of [target, ...sources].flatMap(r => r.stories || [])) {
      const k = storyKey(st), prev = seen.get(k);
      if (!prev) seen.set(k, { ...st });
      else { if (st.read) prev.read = true; if (st.book) prev.book = true; }
    }
    out.stories = [...seen.values()];
  }
  out.copies = copies;
  out.notes = notes.join('\n\n');
  out.genre = genre;
  out.links = links;
  if (kind === 'games') { if (dlc.length) out.dlc = dlc; else delete out.dlc; }
  if (notDup.size) out.notDuplicateOf = [...notDup].sort((a, b) => a - b); else delete out.notDuplicateOf;
  // TV: per-copy seasons carry the title's; the normalizer rebuilds the union.
  if (kind === 'media') {
    if (copies.length) delete out.seasons;
    else out.seasons = [...new Set([target, ...sources].flatMap(r => r.seasons || []))].sort((a, b) => a - b);
  }
  delete out.platforms;
  if (opts.title) out.title = opts.title;
  if (kind === 'books' && opts.author != null) out.author = opts.author;
  if (kind === 'books') delete out._searchStr;
  return normalize(out);
}
