// series-lookup.js — the series (and number in it) for an ISBN, for the ISBN
// lookup in scan-core.js. Loaded right after scan-core.js.
//
// Open Library's /api/books?jscmd=data — what lookupISBN reads — has no
// series field at all. The edition record (/isbn/{isbn}.json) does, for many
// books, as free catalogue text in whatever shape the cataloguer typed:
//   "The expanse -- bk. 1"   "The Mistborn Saga #1"   "The Stormlight Archive"
//   "The Kingkiller Chronicle, Day 1; Daw Books Collectors #1396"
// so it is parsed here into the app's "Name #N".
//
// Google Books is not used: its seriesInfo carries an opaque series id and a
// number, never the series' name, and is rarely filled in.
//
// Hardcover has real series data with positions, but only with a token, so it
// is opt-in: asked only when a token is saved, and only when Open Library has
// no number. Its docs say a personal token should not be used from a browser
// (client-side use is planned); the token stays in this browser's storage and
// is sent only to Hardcover. See the key dialog's wording in index.html.

const OPENLIBRARY_EDITION_URL = 'https://openlibrary.org/isbn';
const HARDCOVER_API_URL   = 'https://api.hardcover.app/v1/graphql';
const HARDCOVER_KEY_STORE = 'hardcoverToken';

const SERIES_NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, eleven: 11, twelve: 12, first: 1, second: 2, third: 3, fourth: 4, fifth: 5 };
// A publisher's numbered imprint ("Daw Books Collectors #1396") is not the
// book's place in its story: no real series runs this long.
const SERIES_MAX_NUMBER = 200;

// Library catalogues write "The expanse"; the app wants "The Expanse". Only a
// name with no capital after its first letter is touched, so "His Dark
// Materials" or "Discworld" stay as typed.
function seriesTitleCase(name) {
  if (/[A-Z]/.test(name.slice(1))) return name;
  const small = /^(a|an|and|at|by|for|in|of|on|or|the|to|with)$/;
  return name.split(' ').map((w, i) => (i && small.test(w)) ? w : w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

// A publisher's line rather than a story ("Penguin classics", "Daw Books
// Collectors #1396", "Large print books"): never offered as the series.
const PUBLISHER_SERIES = /\b(classics?|collectors?|paperbacks?|press|large print|imprint|edition)\b/i;
const SERIES_MARKER = /(?:\b(?:bk|book|vol|volume|v|no|number|nr|part|pt|day|tome)\b\.?\s*|#\s*)/;

// One catalogue series string -> { name, number } (number '' when unknown), or null.
function parseSeriesText(raw) {
  // "A ; B" holds two statements: the book's own first, a publisher's numbered
  // line after it. But "Name ; 8" (the MARC shape) is one: the 8 is the number.
  const parts = [];
  for (const seg of String(raw || '').split(/\s*;\s*/)) {
    const t = seg.trim().replace(/^[([]\s*|\s*[)\]]$/g, '').trim();
    if (parts.length && new RegExp(`^${SERIES_MARKER.source}?(\\d+(?:\\.\\d+)?)$`, 'i').test(t)) parts[parts.length - 1] += ` #${t.match(/[\d.]+$/)[0]}`;
    else if (t) parts.push(t);
  }
  for (let s of parts) {
    s = s.replace(/^[([]\s*|\s*[)\]]$/g, '').replace(/\s+/g, ' ').trim();
    if (!s || PUBLISHER_SERIES.test(s)) continue;
    let number = '', name = s;
    const marked = s.match(new RegExp(`^(.*?)[\\s,.:\\-–—(]*${SERIES_MARKER.source}(\\d+(?:\\.\\d+)?|[a-z]+)\\s*\\)?$`, 'i'));
    const m = marked
           || s.match(/^(.*?)\s*[,(:]\s*(\d+(?:\.\d+)?)\s*\)?$/)        // "Name, 3" / "Name (3)"
           || s.match(/^(.*?)\s+(\d+(?:\.\d+)?)$/);                     // "Name 3"
    if (m && m[1].trim()) {
      const n = /^\d/.test(m[2]) ? Number(m[2]) : SERIES_NUMBER_WORDS[m[2].toLowerCase()];
      if (n !== undefined && n <= SERIES_MAX_NUMBER) { name = m[1]; number = String(n); }
      else if (n !== undefined && marked) continue;   // "#1396": a publisher's numbering
    }
    name = name.replace(/[\s,.:;\-–—]+$/, '').trim();
    if (name) return { name: seriesTitleCase(name), number };
  }
  return null;
}

const seriesString = p => (p ? (p.number ? `${p.name} #${p.number}` : p.name) : '');

// The edition's own series statements, best first: one with a number wins.
function seriesFromEdition(rec) {
  const parsed = [].concat((rec && rec.series) || []).map(parseSeriesText).filter(Boolean);
  return parsed.find(p => p.number) || parsed[0] || null;
}

// Open Library work subjects can carry "series:Harry_Potter" — a name, no number.
function seriesFromSubjects(subjects) {
  for (const s of subjects || []) {
    const m = String(s || '').match(/^series:(.+)$/i);
    if (m) {
      const name = m[1].replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
      if (name) return { name: seriesTitleCase(name.toLowerCase()), number: '' };
    }
  }
  return null;
}

async function olEditionSeries(isbn) {
  try {
    const res = await fetchWithTimeout(`${OPENLIBRARY_EDITION_URL}/${isbn}.json`);
    return res.ok ? seriesFromEdition(await res.json()) : null;
  } catch { return null; }
}


// ─── HARDCOVER ────────────────────────────────────────────────────────
// Hardcover's settings page shows the token as "Bearer eyJ…"; either form is kept bare.
function hardcoverToken() {
  try { return (localStorage.getItem(HARDCOVER_KEY_STORE) || '').trim().replace(/^bearer\s+/i, ''); }
  catch { return ''; }
}

async function hardcoverQuery(query, variables, token = hardcoverToken()) {
  const res = await fetchWithTimeout(HARDCOVER_API_URL, SCAN_LOOKUP_TIMEOUT, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ query, variables }),
  });
  if (res.status === 401 || res.status === 403) throw new Error('Hardcover did not accept the token.');
  if (res.status === 429) throw new Error('Hardcover is rate limiting requests — try again in a minute.');
  if (!res.ok) throw new Error(`Hardcover error (HTTP ${res.status})`);
  const body = await res.json();
  if (body.errors && body.errors.length) throw new Error(body.errors[0].message || 'Hardcover query failed.');
  return body.data || {};
}

const HARDCOVER_SERIES_QUERY = `query SeriesByIsbn($isbn: String!) {
  editions(where: {_or: [{isbn_13: {_eq: $isbn}}, {isbn_10: {_eq: $isbn}}]}, limit: 1) {
    book { book_series { position featured series { name } } }
  }
}`;

// -> { name, number } or null. The featured entry is the book's main series
// (a Cosmere book is also in "The Cosmere"); then any with a position.
async function hardcoverSeries(isbn) {
  const token = hardcoverToken();
  if (!token) return null;
  try {
    const data = await hardcoverQuery(HARDCOVER_SERIES_QUERY, { isbn }, token);
    const book = data.editions && data.editions[0] && data.editions[0].book;
    const all = ((book && book.book_series) || []).filter(x => x && x.series && x.series.name);
    const pick = all.find(x => x.featured) || all.find(x => x.position != null) || all[0];
    if (!pick) return null;
    const pos = pick.position == null ? '' : String(Number(pick.position));
    return { name: String(pick.series.name).trim(), number: pos === 'NaN' ? '' : pos };
  } catch { return null; }
}


// ─── THE CHAIN ────────────────────────────────────────────────────────
// -> { series: "Name #N" | "Name" | "", hc: whether Hardcover was asked }.
// Open Library edition with a number → Hardcover (token only) → Open Library
// edition name → a "series:" subject. Never throws: no series is the same
// outcome as before this existed.
async function lookupSeries(isbn, subjects) {
  const ol = await olEditionSeries(isbn);
  if (ol && ol.number) return { series: seriesString(ol), hc: false };
  const asked = !!hardcoverToken();
  const hc = asked ? await hardcoverSeries(isbn) : null;
  if (hc) return { series: seriesString(hc), hc: true };
  return { series: seriesString(ol || seriesFromSubjects(subjects)), hc: asked };
}

// A cached lookup is complete if it has been asked for a series at all, and —
// once a Hardcover token exists — if it has a number or Hardcover was asked.
function seriesLookupStale(cached) {
  if (!cached || typeof cached.series !== 'string') return true;
  return !!hardcoverToken() && !cached.seriesHc && !/#\S+$/.test(cached.series);
}

// Fills the form's series from a lookup, unless the user typed their own: a
// value the last lookup put there may be replaced, anything else is kept.
function fillSeriesFromLookup(series) {
  const name = document.getElementById('f-series');
  const num  = document.getElementById('f-seriesIndex');
  if (!series || !name || !num) return false;
  const current = seriesString({ name: name.value.trim(), number: num.value.trim() });
  if (current && current !== name.dataset.lookupFilled) return false;
  setSeriesFields(series);
  name.dataset.lookupFilled = seriesString({ name: name.value.trim(), number: num.value.trim() });
  return true;
}


// ─── HARDCOVER TOKEN SETTINGS ─────────────────────────────────────────
function openHardcoverKeyModal() {
  document.getElementById('hardcoverKeyInput').value = hardcoverToken();
  hardcoverKeyStatus('');
  document.getElementById('hardcoverKeyModal').classList.add('open');
  document.getElementById('hardcoverKeyInput').focus();
}

function closeHardcoverKeyModal() {
  document.getElementById('hardcoverKeyModal').classList.remove('open');
}

function handleHardcoverKeyBackdrop(e) {
  if (e.target === document.getElementById('hardcoverKeyModal')) closeHardcoverKeyModal();
}

function hardcoverKeyStatus(msg, isError) {
  const el = document.getElementById('hardcoverKeyStatus');
  if (!el) return;
  el.textContent = msg || '';
  el.classList.toggle('hint-error', !!isError);
}

async function saveHardcoverKey() {
  const token = document.getElementById('hardcoverKeyInput').value.trim().replace(/^bearer\s+/i, '');
  if (!token) { clearHardcoverKey(); return; }
  hardcoverKeyStatus('Checking with Hardcover…');
  try {
    const data = await hardcoverQuery('query { me { username } }', {}, token);
    if (!data.me) throw new Error('Hardcover did not accept the token.');
  } catch (err) {
    hardcoverKeyStatus(err.message || 'Could not verify the token.', true);
    return;
  }
  try { localStorage.setItem(HARDCOVER_KEY_STORE, token); }
  catch {
    hardcoverKeyStatus('Could not save the token (storage is full or blocked).', true);
    return;
  }
  hardcoverKeyStatus('Saved. ISBN lookups will ask Hardcover for series.');
  setTimeout(closeHardcoverKeyModal, 900);
}

function clearHardcoverKey() {
  try { localStorage.removeItem(HARDCOVER_KEY_STORE); } catch { /* ignore */ }
  document.getElementById('hardcoverKeyInput').value = '';
  hardcoverKeyStatus('Token removed. Series come from Open Library only.');
}
