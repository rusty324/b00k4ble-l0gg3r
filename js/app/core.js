// core.js — shared, stateless utilities: config, ownership-link
// handling, sort keys, record normalization, and esc(). No app state,
// no rendering. Split out of app.js for readability; loaded first.

// ─── CONFIGURATION ────────────────────────────────────────────────────
const PAGE_SIZE = 48;

// "1 book", "0 books", "2 copies": a count with its noun in the right number.
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;


// ─── OWNERSHIP LINKS ──────────────────────────────────────────────────
// A link recorded by the user for where they own an item, in either of two
// forms. An https link (the service's own Share button) is claimed by the
// installed app via universal / app links and otherwise opens the website —
// the page cannot influence or detect which, so it is labelled "Open on X".
// An app-scheme link (`youtube://…`) goes straight to the app and does
// nothing at all without it, so it is labelled and previewed as an app link.

// esc() escapes HTML but says nothing about URL schemes, so `javascript:…`
// would survive into an href untouched. Links can also arrive via
// importData() from a shared file, so this is not purely self-inflicted.
//
// What actually matters is *which* schemes are dangerous, not whether a
// scheme is http. `javascript:` and friends run script in this page's own
// origin; an app scheme like `youtube://` is handed straight to the OS and
// can do no more than the app it opens. So deny the executable ones by name
// and let the rest through, otherwise the field refuses the very links the
// user is trying to record.
const BLOCKED_SCHEMES = new Set([
  'javascript:', 'vbscript:', 'data:', 'blob:', 'filesystem:',
  'file:', 'about:', 'view-source:', 'ws:', 'wss:',
]);

function safeUrl(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\u0000-\u0020]/g, '');   // "\u0001javascript:" is tolerated by browsers
  let u;
  try { u = new URL(cleaned); } catch { return null; }     // also rejects relative URLs
  // A scheme must look like one: URL() lowercases it, and this shuts out
  // any non-ASCII lookalike that slipped through parsing.
  if (!/^[a-z][a-z0-9+.-]*:$/.test(u.protocol)) return null;
  if (BLOCKED_SCHEMES.has(u.protocol)) return null;
  // A bare `youtube:` with nothing after it parses fine and points nowhere.
  if (!u.host && !u.pathname && !u.search && !u.hash) return null;
  return u.href;
}

function isWebLink(url) {
  return /^https?:/.test(url);
}

// Longest hostname suffix wins, so app.primevideo.com beats amazon.com.
// Never substring-match the whole URL: evil.com/?x=netflix.com must not pass.
const LINK_SERVICES = [
  ['netflix.com',       'Netflix'],      ['primevideo.com',    'Prime Video'],
  ['watch.amazon.com',  'Prime Video'],  ['disneyplus.com',    'Disney+'],
  ['max.com',           'Max'],          ['hbomax.com',        'Max'],
  ['tv.apple.com',      'Apple TV'],     ['hulu.com',          'Hulu'],
  ['paramountplus.com', 'Paramount+'],   ['peacocktv.com',     'Peacock'],
  ['bbc.co.uk',         'BBC iPlayer'],  ['itv.com',           'ITVX'],
  ['youtube.com',       'YouTube'],      ['channel4.com',      'Channel 4'],
  // The short addresses a share sheet copies, which would otherwise read as
  // the raw host ("youtu.be", "amzn.to").
  ['youtu.be',          'YouTube'],      ['amzn.to',           'Amazon'],
  ['amzn.eu',           'Amazon'],       ['a.co',              'Amazon'],
  ['spotify.link',      'Spotify'],      ['goodreads.page.link', 'Goodreads'],
  ['read.amazon.com',   'Kindle'],       ['audible.com',       'Audible'],
  ['audible.co.uk',     'Audible'],      ['amazon.com',        'Amazon'],
  ['amazon.co.uk',      'Amazon'],       ['kobo.com',          'Kobo'],
  ['play.google.com',   'Play Books'],   ['books.apple.com',   'Apple Books'],
  ['share.libbyapp.com','Libby'],        ['libbyapp.com',      'Libby'],
  ['overdrive.com',     'Libby'],        ['hoopladigital.com', 'hoopla'],
  ['goodreads.com',     'Goodreads'],    ['thestorygraph.com', 'StoryGraph'],
  ['spotify.com',       'Spotify'],      ['storytel.com',      'Storytel'],
  ['steampowered.com',  'Steam'],        ['playstation.com',   'PlayStation'],
  ['xbox.com',          'Xbox'],         ['steamcommunity.com', 'Steam'],
  // Valve's own URL shortener — what the Steam mobile app's share sheet
  // actually copies, so without this a shared game reads as "s.team".
  ['s.team',            'Steam'],
  // Xbox store pages live under both hosts; the Store app shares this one.
  ['microsoft.com',     'Xbox'],
];

// Most app schemes are just the service's name (`youtube:`, `spotify:`), so
// they resolve through the domain table for free. These are the ones that
// aren't, and would otherwise be labelled with the raw scheme.
const SCHEME_ALIASES = {
  'nflx': 'netflix.com',   'aiv': 'primevideo.com',
  'vnd.youtube': 'youtube.com', 'hbomax': 'max.com',
  'ibooks': 'books.apple.com',  'itms-books': 'books.apple.com',
  'com.audible.application': 'audible.com',
  'overdrive': 'overdrive.com', 'videos': 'tv.apple.com',
  // Valve's own store buttons have used steam://run/<appid> and
  // steam://store/<appid> to launch straight into the client since Steam's
  // earliest days — a real, long-documented protocol, unlike the
  // undocumented youtube: scheme.
  'steam': 'steampowered.com',
  // The PlayStation App's own scheme, which its share sheet can emit.
  'com.scee.psxandroid': 'playstation.com',
  'playstation': 'playstation.com', 'psns': 'playstation.com',
  'ms-windows-store': 'xbox.com', 'msxbox': 'xbox.com',
};

function serviceForDomain(domain) {
  const hit = LINK_SERVICES.find(([d]) => d === domain);
  return hit ? hit[1] : null;
}

function linkServiceName(url) {
  let u;
  try { u = new URL(url); } catch { return 'link'; }

  // An app scheme has no hostname to match on — `youtube://watch?v=x` parses
  // with an empty host — so name it from the scheme instead.
  if (!isWebLink(url)) {
    const scheme = u.protocol.slice(0, -1);
    return serviceForDomain(SCHEME_ALIASES[scheme] || `${scheme}.com`)
      || scheme.replace(/^./, c => c.toUpperCase());
  }

  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  let best = null;
  for (const [domain, name] of LINK_SERVICES) {
    if (host === domain || host.endsWith('.' + domain)) {
      if (!best || domain.length > best[0].length) best = [domain, name];
    }
  }
  if (best) return best[1];
  return selfHostedService(u) || host;   // unknown domains still get a usable label
}

// Servers people run at home have no fixed domain — `192.168.1.20:13378`,
// `abs.example.lan`, whatever the reverse proxy says — so they are named by the
// shape of the page address instead. Only reached for a host the table above
// does not know, so a real store's /book/123 is never mistaken for Calibre.
//   Audiobookshelf  …/item/li_<id>             (ids always start li_)
//   Calibre-Web     …/book/<n>  …/read/<n>/<format>
//   Jellyfin        …/web/…#/details?id=<id>   (older builds: #!/details?id=)
// A path prefix (a reverse proxy serving /abs/) is fine: each pattern is
// anchored at the end, not the start.
function selfHostedService(u) {
  if (/\/item\/li_[\w-]+\/?$/.test(u.pathname)) return 'Audiobookshelf';
  if (/\/(book\/\d+|read\/\d+\/\w+)\/?$/.test(u.pathname)) return 'Calibre';
  if (/\/web\/(index\.html)?$/.test(u.pathname) && /^#!?\/details\?(.*&)?id=/.test(u.hash)) return 'Jellyfin';
  return null;
}

function normalizeLinks(raw) {
  const list = Array.isArray(raw) ? raw : (typeof raw === 'string' ? [raw] : []);
  const out = [];
  const seen = new Set();
  list.forEach(entry => {
    const url = safeUrl(typeof entry === 'string' ? entry : (entry && entry.url));
    if (url && !seen.has(url)) { seen.add(url); out.push(url); }
  });
  return out;
}

// Applied to the finished object rather than spread into it: the normalizers
// start from `...raw`, so an empty result has to *remove* the key the spread
// already copied, not merely decline to add one. An item with no links then
// exports exactly as it did before this feature existed.
function applyLinks(obj, raw) {
  const links = normalizeLinks(raw);
  if (links.length) obj.links = links;
  else delete obj.links;
  return obj;
}

// Same idea for the optional text fields. The modals read every input on save
// whether or not it was touched, so without this a book edited once picks up
// isbn:"", asin:"", coverUrl:"" and notes:"" for good — carried in every
// export and every push after that. An empty field is absence, not a value.
const OPTIONAL_TEXT = ['isbn', 'asin', 'coverUrl', 'posterUrl', 'notes', 'year', 'narrator', 'finished', 'subseries', 'subsubseries', 'subtitle'];

function dropEmpty(obj) {
  for (const k of OPTIONAL_TEXT) {
    if (obj[k] === '' || obj[k] == null) delete obj[k];
  }
  return obj;
}


// A real anchor, not a button: a phone only hands a URL to an app when the
// navigation comes from a genuine tap on an <a>, which a JS-driven
// button click does not preserve.
//
// Web links open in a new tab so the library stays put. App-scheme links
// must not: the browser cannot render `youtube://`, so a new tab would be
// left blank and orphaned whether or not the handoff worked.
function renderLinkButtons(links, compact) {
  const list = normalizeLinks(links);
  if (!list.length) return '';
  const shown = compact ? list.slice(0, 1) : list;
  return shown.map(url => {
    const name = linkServiceName(url);
    const web  = isWebLink(url);
    const tab  = web ? ' target="_blank" rel="noopener noreferrer"' : '';
    const title = web ? `Open on ${name}` : `Open in the ${name} app`;
    return `<a class="btn btn-sm link-btn${web ? '' : ' link-btn-app'}" href="${esc(url)}"${tab}
      title="${esc(title)}" onclick="event.stopPropagation()">↗ ${compact ? '' : esc(name)}</a>`;
  }).join('');
}


// Shows what each pasted line was understood as, so a typo or a blocked
// scheme is visible before saving rather than silently dropped. App-scheme
// links are marked as such: they open nothing without the app installed,
// which is a real trade-off the user should see while typing.
function previewLinks(prefix) {
  if (linkPillMode(prefix)) return;   // pills are their own preview (link-pills.js)
  const ta  = document.getElementById(`${prefix}-links`);
  const box = document.getElementById(`${prefix}-links-preview`);
  if (!ta || !box) return;
  const lines = ta.value.split('\n').map(l => l.trim()).filter(Boolean);
  box.innerHTML = lines.map(line => {
    const url = safeUrl(line);
    if (!url) return `<span class="link-chip link-chip-bad">not a usable link</span>`;
    const name = esc(linkServiceName(url));
    return isWebLink(url)
      ? `<span class="link-chip">${name}</span>`
      : `<span class="link-chip link-chip-app" title="Opens only if the app is installed">${name} app</span>`;
  }).join('');
}

// Share sheets rarely copy a bare URL — YouTube's gives you
// `Watch "X" on YouTube: https://youtu.be/…` — so take the first token that
// survives safeUrl() rather than assuming the clipboard holds only a link.
//
// Scanning prose needs a stricter test than storing does. Now that any
// scheme is allowed, the `YouTube:` in that very sentence is a well-formed
// app URL and would win the race, so demand either `://` or the
// colon-separated form apps actually use (`spotify:album:…`). A plain
// English word followed by a colon has neither.
function looksLikeLink(token) {
  return token.includes('://') || (token.match(/:/g) || []).length >= 2;
}

function firstUrlIn(text) {
  for (const token of String(text || '').split(/[\s<>"'`]+/)) {
    if (!looksLikeLink(token)) continue;
    // A URL at the end of a sentence keeps the sentence's punctuation.
    // Far more common than a URL that genuinely ends in one of these.
    const url = safeUrl(token.replace(/[.,;:!?)\]]+$/, '')) || safeUrl(token);
    if (url) return url;
  }
  return null;
}

const _pasteTimers = {};

function pasteMsg(prefix, text, bad) {
  const el = document.getElementById(`${prefix}-links-msg`);
  if (!el) return;
  el.textContent = text;
  el.className = 'paste-msg' + (bad ? ' paste-msg-bad' : '');
  clearTimeout(_pasteTimers[prefix]);
  if (text) _pasteTimers[prefix] = setTimeout(() => { el.textContent = ''; }, 4000);
}

// Saves the switch back and forth: copy in the service's app, come back,
// tap once. Appends to the raw field value rather than the normalized list,
// so a half-typed line the user is still working on is not thrown away.
async function pasteLink(prefix) {
  const ta = document.getElementById(`${prefix}-links`);
  if (!ta && !linkPillMode(prefix)) return;
  if (!navigator.clipboard || !navigator.clipboard.readText) {
    return pasteMsg(prefix, 'This browser will not share the clipboard — paste into the box above.', true);
  }

  let text = '';
  try { text = await navigator.clipboard.readText(); }
  catch { return pasteMsg(prefix, 'Clipboard access was declined — paste into the box above.', true); }

  const url = firstUrlIn(text);
  if (!url) return pasteMsg(prefix, 'No link on the clipboard. Copy one from the service first.', true);

  if (linkPillMode(prefix)) {
    return pasteMsg(prefix, addLinkPill(prefix, url) ? `Added ${linkServiceName(url)}.` : `That ${linkServiceName(url)} link is already here.`, false);
  }
  const raw = ta.value.replace(/\s+$/, '');
  if (normalizeLinks(raw.split('\n')).includes(url)) {
    return pasteMsg(prefix, `That ${linkServiceName(url)} link is already here.`, false);
  }

  ta.value = raw ? `${raw}\n${url}` : url;
  previewLinks(prefix);
  pasteMsg(prefix, `Added ${linkServiceName(url)}.`, false);
  // A store link is the games form's one source of metadata, so act on it
  // immediately rather than waiting for the debounced input path.
  if (prefix === 'g') gameAutofillFromLinks();
}

function readLinksField(prefix) {
  if (linkPillMode(prefix)) return linkPillsForSave(prefix);
  const ta = document.getElementById(`${prefix}-links`);
  return ta ? normalizeLinks(ta.value.split('\n')) : [];
}

function setLinksField(prefix, links) {
  const ta = document.getElementById(`${prefix}-links`);
  if (linkPillMode(prefix)) setLinkPills(prefix, links);
  else if (ta) ta.value = normalizeLinks(links).join('\n');
  // readText() is missing entirely in some browsers, so offer the button
  // only where it can work; a click still reports a refusal on its own.
  const btn = document.getElementById(`${prefix}-links-paste`);
  if (btn) btn.style.display = (navigator.clipboard && navigator.clipboard.readText) ? '' : 'none';
  pasteMsg(prefix, '');
  previewLinks(prefix);
}


// ─── SORT KEYS ────────────────────────────────────────────────────────

// Libraries file "The Hobbit" under H. Only English articles are stripped:
// to an English reader "La La Land" and "Der Untergang" are titles in their
// own right, and reshelving those under L and U would surprise more than it
// helps. \b is not enough — "An" must not match "Animal Farm" — so the
// article has to be followed by whitespace.
const LEADING_ARTICLE = /^(?:the|a|an)\s+/i;
// Sorting skips only "The": "A Little To The Left" stays under A, where a
// reader looks for it, while "The Witcher" still files under W. (Duplicate
// matching ignores all three — "A Little To The Left" and "Little To The
// Left" are one title.)
const SORT_ARTICLE = /^the\s+/i;

// ─── STATUSES ─────────────────────────────────────────────────────────
// Every status each library offers, in the order the form, the filter and
// bulk edit show them: [value, label, badge class]. The one list all of them
// read, so a status is added here and nowhere else (the book form's radios
// and the Books tab's filter pills are static in index.html and list the
// same values).
const STATUSES = {
  books: [['want', 'Want to read', 'badge-want'], ['reading', 'Reading', 'badge-reading'], ['read', 'Read', 'badge-read'],
          ['not-interested', 'Not Interested', 'badge-nope']],
  media: [['want', 'Want to Watch', 'badge-want'], ['watched', 'Watched', 'badge-watched'],
          ['not-interested', 'Not Interested', 'badge-nope']],
  games: [['want', 'Want to Play', 'badge-want'], ['playing', 'Playing', 'badge-reading'], ['completed', 'Completed', 'badge-watched'],
          ['on-hold', 'On Hold/Dropped', 'badge-hold'], ['not-interested', 'Not Interested', 'badge-nope']],
};
const statusEntry = (kind, s) => (STATUSES[kind] || []).find(([v]) => v === s);
const statusLabel = (kind, s) => (statusEntry(kind, s) || [, s])[1];
const statusClass = (kind, s) => (statusEntry(kind, s) || [, , 'badge-want'])[2];
const statusPairs = kind => (STATUSES[kind] || []).map(([v, l]) => [v, l]);

// ─── TYPOGRAPHIC PUNCTUATION ──────────────────────────────────────────
// The same text arrives with plain or "smart" punctuation depending on where
// it was typed: iOS Smart Punctuation (on by default) turns ' into ’, " into
// “ ”, -- into — and ... into …, and Open Library, Audible and TMDb each use
// either. So "Old Man's War" and "Old Man’s War" are one series, and
// "Children's" and "Children’s" one genre. Folded only for comparing and
// searching — what is stored and shown keeps the spelling it was given.
const PUNCT_FOLD = [
  [/[\u2018\u2019\u201A\u201B\u2032\u02BC\u0060\u00B4]/g, "'"],   // ‘ ’ ‚ ‛ ′ ʼ ` ´
  [/[\u201C\u201D\u201E\u201F\u2033]/g, '"'],                    // “ ” „ ‟ ″
  [/[\u2010-\u2015\u2212]/g, '-'],                                 // ‐ ‑ ‒ – — ― −
  [/\u2026/g, '...'],                                               // …
  [/[\u00A0\u2007\u202F]/g, ' '],                                   // non-breaking spaces
];
function foldPunct(s) {
  let out = String(s == null ? '' : s);
  for (const [re, plain] of PUNCT_FOLD) out = out.replace(re, plain);
  return out;
}
// What search compares: folded, lowercased, accents dropped ("García" →
// "garcia"). Applied to both the query and the text searched, so either
// spelling finds either.
const searchFold = s => foldPunct(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// Punctuation a search may leave out. Kept, because dropping them changes
// what is asked for: "#" ("#1" is a place in a series, "1" is in every ISBN)
// and a decimal point ("#1.5" is not "#15").
const SEARCH_PUNCT = /(\d\.(?=\d))|(?!#)\p{P}/gu;
const dropPunct = (s, to) => s.replace(SEARCH_PUNCT, (m, decimal) => decimal || to);
// Folded text with its punctuation closed up ("survivor's" → "survivors",
// "j. r. r." → "jrr") and opened out ("spider-man" → "spider man"): people
// type either.
const punctClosed = s => dropPunct(s.replace(/(^|[^\p{L}\p{N}])(\p{L}\.(?:\s+\p{L}\.)+)/gu,
  (m, before, initials) => before + initials.replace(/\s+/g, '')), '');
const punctOpened = s => dropPunct(s, ' ').replace(/\s+/g, ' ').trim();

// Whether every word of the query appears somewhere in the text, in any
// order, together or apart: "dresden butcher" finds Storm Front by its
// series and author. Punctuation missing from either side is no mismatch:
// "survivors quest" finds Survivor's Quest. A word that is only punctuation
// ("&") counts only when the query has nothing else. An empty query matches
// everything.
function matchesAll(haystack, query) {
  const text = searchFold(haystack);
  const words = searchFold(query).split(/\s+/).filter(Boolean);
  const worded = words.filter(w => punctClosed(w));
  if (!worded.length) return words.every(w => text.includes(w));
  let closed, opened;
  return worded.every(w => text.includes(w)
    || (closed ??= punctClosed(text)).includes(punctClosed(w))
    || (opened ??= punctOpened(text)).includes(punctOpened(w)));
}
// Two names that mean the same thing — series, genre, author, DLC: case,
// spacing and typographic punctuation aside.
const textKey = s => searchFold(s).replace(/\s+/g, ' ').trim();

// One spelling per textKey among `values` — whichever is used most (the
// first seen on a tie).
function preferredSpellings(values) {
  const counts = new Map();   // key -> Map(spelling -> uses)
  for (const v of values) {
    const s = String(v == null ? '' : v).trim();
    if (!s) continue;
    const k = textKey(s);
    if (!counts.has(k)) counts.set(k, new Map());
    const c = counts.get(k);
    c.set(s, (c.get(s) || 0) + 1);
  }
  const out = new Map();
  for (const [k, c] of counts) {
    let best = null, bestN = 0;
    for (const [s, n] of c) if (n > bestN) { best = s; bestN = n; }
    out.set(k, best);
  }
  return out;
}

// ─── SERIES ───────────────────────────────────────────────────────────
// A book's series is one "Name #N" string ("#" optional; N may be 4.5),
// edited as two inputs. Every reader splits it here. A bundle — an omnibus
// holding books 1 to 3 — is "Name #1-3", with any dash (iOS may have made a
// typed "-" into "–").
// A number may be written without its leading zero (".5"): older saves
// stored it that way, and joinSeries now adds the zero.
const SERIES_NUM = '(?:\\d+(?:\\.\\d+)?|\\.\\d+)';
const SERIES_NUMBERED = new RegExp(`^(.+?)[\\s#]+(${SERIES_NUM}(?:\\s*[-\\u2010-\\u2015]\\s*${SERIES_NUM})?)$`);
const SERIES_NUMBER_ONLY = new RegExp(`^${SERIES_NUM}(?:\\s*[-\\u2010-\\u2015]\\s*${SERIES_NUM})?$`);
function splitSeries(series) {
  const s = String(series || '').trim();
  const m = s.match(SERIES_NUMBERED);
  return m ? { name: m[1].trim(), number: m[2].replace(/\s+/g, '') } : { name: s, number: '' };
}
// The numbers a series number covers: "2" -> [2], "4.5" -> [4.5], and a
// bundle "1-3" -> [1, 2, 3]. A range that runs backwards or implausibly far
// (a typo, or "#1-300") counts as just its two ends.
function seriesNumbers(number) {
  const parts = String(number || '').split(/[-\u2010-\u2015]/).map(p => p.trim());
  if (!parts[0]) return [];
  const [a, b] = parts.map(Number);
  if (!Number.isFinite(a)) return [];
  if (!Number.isFinite(b) || b === a) return [a];
  if (Number.isInteger(a) && Number.isInteger(b) && b > a && b - a <= 50)
    return Array.from({ length: b - a + 1 }, (_, i) => a + i);
  return [Math.min(a, b), Math.max(a, b)];
}
const seriesKey = textKey;

// One spelling per series — whichever the most books use — keyed by
// seriesKey. What the series suggestions offer, what "What am I missing?"
// calls it, and what a new variant typed in the form becomes. excludeId
// leaves one book out — the one being edited, whose own old spelling must
// not outvote what is being typed over it.
const seriesSpellings = (excludeId = null) =>
  preferredSpellings(books.filter(b => b.id !== excludeId).map(b => splitSeries(b.series).name));

// Books, Movies & TV and Games all have a series, and within it an optional
// sub-series ("Cosmere #4" with "Mistborn #2"): two "Name #N" strings,
// `series` and `subseries` (and a third level, `subsubseries`: Cosmere >
// Mistborn > Era 1), each read through splitSeries. The number in the
// series orders the whole series; the one in the sub-series orders just it.
const SERIES_KINDS = ['books', 'media', 'games'];
const seriesText = v => String(v == null ? '' : v).trim().replace(/\s+/g, ' ');
// One spelling per name, as seriesSpellings, for any kind. The series and
// sub-series fields share one pool of names: a sub-series is offered in the
// series box and the other way round, and either takes the library's
// spelling of a name the other already uses ("Cosmere" typed as a sub-series).
const seriesSpellingsOf = (kind, excludeId = null) =>
  preferredSpellings(collectionArray(kind).filter(r => r.id !== excludeId)
    .flatMap(r => [r.series, r.subseries, r.subsubseries].map(v => splitSeries(v).name)));
// An anthology — a book collecting stories — lists them: `stories`, in
// contents order, each { title, author?, series? }. The author is only kept
// when it is the story's own to say (an anthology of many hands); the
// series is a "Name #N" string like a book's, so a story can sit at its
// point in a series ("Cosmere #3.5") or in several different ones across
// the anthology. A story is not a volume — it never fills a series's gaps —
// unless it is marked `book: true`: a whole novel that came in a box set or
// omnibus, which counts as owned in its series. `read: true` marks a story
// finished, since the anthology's own status can only say so for the whole.
function normalizeStories(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const r of raw) {
    const s = typeof r === 'string' ? { title: r } : (r && typeof r === 'object' ? r : null);
    if (!s) continue;
    const title = seriesText(s.title);
    if (!title) continue;
    const story = { title };
    const author = seriesText(s.author), series = seriesText(s.series);
    if (author) story.author = author;
    if (series) story.series = series;
    if (s.book === true) story.book = true;
    if (s.read === true) story.read = true;
    // Its place in its series' arranged reading orders (reading-orders.js),
    // as a book holds one: only while it is in a series.
    if (series) {
      for (const k of ['chronoOrder', 'customOrder']) { const n = Number(s[k]); if (s[k] != null && s[k] !== '' && Number.isFinite(n) && n > 0) story[k] = n; }
      const named = normalizeCustomOrders(s.customOrders);
      if (named) story.customOrders = named;
    }
    out.push(story);
  }
  return out;
}
const storyKey = st => [st.title, st.author, st.series].map(x => textKey(x || '')).join('|');
// A book already in the library inside an anthology, omnibus or box set:
// { book, story } for the first story that is `draft` (same title, and an
// author that agrees — the story's own, or else the anthology's). The add form
// warns on it. Not part of sameRecord: Find duplicates would offer to merge a
// box set with the standalone copy of one of its books.
function findInAnthology(draft, excludeId = null) {
  const tk = dupTitleKey(draft.title);
  if (!tk) return null;
  for (const b of books) {
    if (b.id === excludeId) continue;
    const story = (b.stories || []).find(st => dupTitleKey(st.title) === tk && namesAgree(draft.author, st.author || b.author));
    if (story) return { book: b, story };
  }
  return null;
}
// Where a story's series puts it: { top, sub, number }, top and sub being
// series keys (sub '' for the series itself). A story names its series as
// the reader knows it, which is often a sub-series: "The Horus Heresy #17"
// in a library that files those books as Warhammer 40,000 > The Horus
// Heresy #17. A name no book uses as its series but some book uses as its
// sub-series is that sub-series, under the series those books are in (the
// one most of them use). -> null for a story with no series.
let _subParents = { at: -1, arr: null, map: null };
function subseriesParents() {
  const at = typeof _booksMutation === 'number' ? _booksMutation : 0;
  if (_subParents.at === at && _subParents.arr === books && _subParents.map) return _subParents.map;
  const tops = new Set(), votes = new Map();   // sub key -> Map(top key -> books)
  for (const b of books) {
    const top = seriesKey(splitSeries(b.series).name);
    if (top) tops.add(top);
    const sub = seriesKey(splitSeries(b.subseries).name);
    if (!top || !sub) continue;
    if (!votes.has(sub)) votes.set(sub, new Map());
    const v = votes.get(sub);
    v.set(top, (v.get(top) || 0) + 1);
  }
  const map = new Map();
  for (const [sub, v] of votes) {
    if (tops.has(sub)) continue;
    let best = null, n = 0;
    for (const [top, c] of v) if (c > n) { best = top; n = c; }
    map.set(sub, best);
  }
  _subParents = { at, arr: books, map };
  return map;
}
function storyPlace(story) {
  const sp = splitSeries(story && story.series);
  const k = seriesKey(sp.name);
  if (!k) return null;
  const parent = subseriesParents().get(k);
  return parent ? { top: parent, sub: k, number: sp.number } : { top: k, sub: '', number: sp.number };
}
// Every story in the library that sits in a series, newest records last:
// [{ book, story, number, sub }] for a series key, in series order — the
// series's own stories (sub '') and those of its sub-series (sub = that
// sub-series's key, numbered in it).
function storiesOfSeries(key) {
  const out = [];
  for (const b of books) for (const story of b.stories || []) {
    const at = storyPlace(story);
    if (at && at.top === key) out.push({ book: b, story, number: at.number, sub: at.sub });
  }
  const first = n => { const x = seriesNumbers(n); return x.length ? Math.min(...x) : Infinity; };
  return out.sort((a, b) => first(a.number) - first(b.number) || a.story.title.localeCompare(b.story.title));
}
// The numbers a book's whole-book stories hold at one place: series `top`,
// sub-series `sub` ('' for the series's own numbering). An omnibus filed in
// a series with no number of its own is a volume by these: "#16–20".
function wholeStoryNumbers(b, top, sub = '') {
  const out = new Set();
  for (const story of b.stories || []) {
    if (!story.book) continue;
    const at = storyPlace(story);
    if (at && at.top === top && at.sub === sub) seriesNumbers(at.number).forEach(n => out.add(n));
  }
  return [...out].sort((x, y) => x - y);
}

// "Cosmere #4 · Mistborn #2" — how a card and a detail sheet show it.
function seriesLine(r) {
  return [r.series, r.subseries, r.subsubseries].map(seriesText).filter(Boolean).join(' · ');
}
// "Name #N", or just "Name", or '' with no name.
// What a typed number field holds, as stored: "#2" -> "2", ".5" -> "0.5",
// "1 - 3" -> "1-3". Anything that is not a number or a range gives '': saved
// as "Name #abc" it would not split back, and the book would land in a new
// series called "Name #abc".
function cleanSeriesNumber(number) {
  const s = String(number == null ? '' : number).trim().replace(/^#+\s*/, '').replace(/\s+/g, '');
  if (!SERIES_NUMBER_ONLY.test(s)) return '';
  return s.replace(/(^|[-\u2010-\u2015])\./g, '$10.');
}
const joinSeries = (name, number) => {
  const n = cleanSeriesNumber(number);
  return name ? (n ? `${name} #${n}` : name) : '';
};

// Gaps in a series the user chose to stop being told about ("What am I
// missing?" → Ignore). Kept on the series's books themselves, so it syncs
// and exports with them: Ignore writes the list to each book of the series,
// and the series's ignored gaps are the union, so losing a book loses nothing.
function normalizeIgnoredGaps(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= 500))].sort((a, b) => a - b);
}

// ─── DUPLICATE DETECTION ──────────────────────────────────────────────
// Loose on spelling, strict on meaning. Case, accents, punctuation, "&" vs
// "and" and a leading article are all ignored — "The Lord of the Rings" and
// "lord of the rings" are the same book — but a subtitle is not, so "Dune"
// does not match "Dune Messiah".
// Find duplicates asks for the same few thousand keys hundreds of thousands
// of times, so the two key functions remember their answers (pure functions
// of a string; the memo is dropped whole when it grows large).
function memoKey(fn) {
  const memo = new Map();
  return x => {
    const k = String(x == null ? '' : x);
    let v = memo.get(k);
    if (v === undefined) {
      if (memo.size > 50000) memo.clear();
      v = fn(k);
      memo.set(k, v);
    }
    return v;
  };
}
const dupTitleKey = memoKey(dupTitleKeyOf);
function dupTitleKeyOf(title) {
  const plain = String(title || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  const t = plain.trim();
  return (t.replace(LEADING_ARTICLE, '') || t).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '');
}

// ─── game editions ────────────────────────────────────────────────────
// "Fallout 4: Game of the Year Edition" is Fallout 4 in another edition; a
// remaster is another copy of the same game, a remake is a game of its own.
// splitEdition takes only a trailing phrase that ends in one of the endings
// below — never a word in the middle — so "Ultimate Chicken Horse" and
// "Gold Rush" stay whole. A title ending in a set word is a bundle of games,
// not an edition: it is left whole and flagged.
const EDITION_WORDS = ['Definitive', 'Complete', 'Game of the Year', 'Special', 'Deluxe', 'Digital Deluxe', 'Ultimate', 'Gold',
  'Anniversary', 'Enhanced', "Collector's", 'Standard', 'HD'];
const EDITION_ENDINGS = ['Edition', 'Remastered', 'Remaster', 'GOTY', "Director's Cut"];
const SET_WORDS = ['Collection', 'Box Set', 'Trilogy', 'Anthology', 'Bundle', 'Legendary Edition', 'Complete Series'];
const reWords = list => list.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/'/g, "['’]?").replace(/ /g, '\\s+')).join('|');
const EDITION_END_RE = new RegExp(`(?:${reWords(EDITION_ENDINGS)})$`, 'i');
const EDITION_TAIL_RE = new RegExp(`\\s((?:(?:${reWords(EDITION_WORDS)})\\s+)*(?:${reWords(EDITION_ENDINGS)}))$`, 'i');
const SET_END_RE = new RegExp(`(?:${reWords(SET_WORDS)})\\)?$`, 'i');

function splitEdition(title) {
  const t = String(title || '').trim();
  if (SET_END_RE.test(t)) return { base: t, edition: '', set: true };
  const ok = (base, edition) => (base.trim() && edition.trim() ? { base: base.trim().replace(/\s*[:\-–—]$/, '').trim(), edition: edition.trim() } : null);
  let m = t.match(/^(.*?)\s*\(([^)]+)\)$/);
  if (m && EDITION_END_RE.test(m[2].trim())) { const r = ok(m[1], m[2]); if (r) return r; }
  m = t.match(/^(.*\S)\s*(?::|\s[-–—])\s*([^:–—]+)$/);
  if (m && EDITION_END_RE.test(m[2].trim())) { const r = ok(m[1], m[2]); if (r) return r; }
  m = t.match(EDITION_TAIL_RE);
  if (m) { const r = ok(t.slice(0, m.index), m[1]); if (r) return r; }
  return { base: t, edition: '' };
}

// Same game by its base title, and no different years without an edition word
// to explain them (Resident Evil 2, 1998 and 2019, are two games).
function sameGame(a, b) {
  const A = splitEdition(a.title), B = splitEdition(b.title);
  const k = dupTitleKey(A.base);
  if (!k || k !== dupTitleKey(B.base)) return false;
  if (A.edition || B.edition) return true;
  const ya = String(a.year || '').trim(), yb = String(b.year || '').trim();
  return !ya || !yb || ya === yb;
}

// The add form's gentler question: a game of the same name from another year
// — a remake, or another copy? Null when there is nothing to ask.
function findRemakeCandidate(draft, excludeId = null) {
  const A = splitEdition(draft.title);
  const k = dupTitleKey(A.base);
  if (!k || A.edition) return null;
  const ya = String(draft.year || '').trim();
  if (!ya) return null;
  return videoGames.find(g => {
    if (g.id === excludeId) return false;
    const B = splitEdition(g.title), yb = String(g.year || '').trim();
    return !B.edition && dupTitleKey(B.base) === k && yb && yb !== ya;
  }) || null;
}

// A book's title with its subtitle, as one: what duplicates are judged on, so
// "Dune" + "Deluxe Edition" and an older record titled "Dune: Deluxe
// Edition" are the same book. Any other record: its title.
const fullTitle = r => {
  const t = String((r && r.title) || '');
  const sub = r && r.subtitle ? String(r.subtitle).trim() : '';
  return sub ? `${t}: ${sub}` : t;
};

// Word order ignored, so "Tolkien, J.R.R." and "J. R. R. Tolkien" agree.
const dupAuthorKey = memoKey(dupAuthorKeyOf);
function dupAuthorKeyOf(author) {
  return String(author || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean).sort().join(' ');
}

// The existing record a draft would duplicate, or null. `draft` is what the
// add form holds; `excludeId` keeps a record from matching itself.
//   books — same ISBN or ASIN outright; else same title, and authors that
//           agree (a blank author on either side does not rule a match out).
//   media — same TMDb id and type outright (TMDb numbers movies and TV
//           separately); else same title and type, and the same year when
//           both have one, so a remake is not a duplicate of the original.
//   games — same title once a trailing edition is set aside (splitEdition):
//           an edition word on either side matches whatever the years; with
//           none, two different years are two games (a remake). Another
//           platform is not another game: it is another copy.
//   wishlist — same type and title, and creators that agree (as books).
// The same rule decides both the add form's warning and ⋯ → Find duplicates
// (js/app/duplicates-view.js), so the two can never disagree.
function findDuplicate(kind, draft, excludeId = null) {
  return collectionArray(kind).find(r => r.id !== excludeId && sameRecord(kind, draft, r)) || null;
}

// Names that agree: equal, or blank on either side (a blank rules nothing out).
const namesAgree = (x, y) => { const a = dupAuthorKey(x), b = dupAuthorKey(y); return !a || !b || a === b; };

// Whether a and b describe the same thing, per the rules above. Symmetric.
function sameRecord(kind, a, b) {
  const tk = dupTitleKey(fullTitle(a));
  const sameTitle = !!tk && dupTitleKey(fullTitle(b)) === tk;
  switch (kind) {
    case 'books':
    {
      // Any edition's ISBN or ASIN in common.
      const ib = bookIsbns(b), ab = bookAsins(b);
      return [...bookIsbns(a)].some(x => ib.has(x)) || [...bookAsins(a)].some(x => ab.has(x)) ||
             (sameTitle && namesAgree(a.author, b.author));
    }
    case 'media': {
      if ((a.type || 'movie') !== (b.type || 'movie')) return false;
      const ya = String(a.year || '').trim(), yb = String(b.year || '').trim();
      return (a.tmdbId != null && b.tmdbId != null && String(a.tmdbId) === String(b.tmdbId)) ||
             (sameTitle && (!ya || !yb || ya === yb));
    }
    case 'games':
      return sameGame(a, b);
    case 'wishlist':
      return (a.type || 'book') === (b.type || 'book') && sameTitle && namesAgree(a.creator, b.creator);
  }
  return false;
}

// ─── SIMILARITY ───────────────────────────────────────────────────────
// sameRecord is yes/no. dupScore says how alike two records are, 0–100, for
// Find duplicates: 100 for anything sameRecord calls the same, less for
// near-misses — a typo ("Harry Poter"), a subtitle on one side only, an
// author's initials written differently ("J. Tolkien" / "J.R.R. Tolkien").
// Each score comes with the reasons, so the list can say why.

// 1 for equal strings, falling towards 0 with each edit (Levenshtein).
// Two rows reused across calls: Find duplicates runs this on every candidate
// pair, and allocating a row per character was most of its time.
let _editRows = [new Int32Array(64), new Int32Array(64)];
function editRatio(a, b) {
  if (a === b) return 1;
  const m = a.length, n = b.length;
  if (!m || !n) return 0;
  if (_editRows[0].length <= n) _editRows = [new Int32Array(n + 1), new Int32Array(n + 1)];
  let [prev, cur] = _editRows;
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const sub = prev[j - 1] + (ca === b.charCodeAt(j - 1) ? 0 : 1);
      const del = prev[j] + 1, ins = cur[j - 1] + 1;
      cur[j] = sub < del ? (sub < ins ? sub : ins) : (del < ins ? del : ins);
    }
    const t = prev; prev = cur; cur = t;
  }
  return 1 - prev[n] / Math.max(m, n);
}

// { score 0–1, why } for two titles.
function dupTitleSimilarity(x, y) {
  const a = dupTitleKey(x), b = dupTitleKey(y);
  if (!a || !b) return { score: 0, why: '' };
  if (a === b) return { score: 1, why: '' };
  // "Dune: Deluxe Edition" vs "Dune": the same title before a subtitle.
  const head = t => dupTitleKey(String(t || '').split(/\s*[:(_]|\s[-–—]\s/)[0]);
  const ha = head(x), hb = head(y);
  if (ha && hb && (ha === b || hb === a || ha === hb) && Math.min(a.length, b.length) >= 3) return { score: 0.9, why: 'subtitle differs' };
  const r = editRatio(a, b);
  const short = a.length < b.length ? a : b, long = short === a ? b : a;
  if (short.length >= 4 && long.startsWith(short)) return { score: Math.max(r, 0.75), why: 'one title is longer' };
  return { score: r, why: r >= 0.6 ? 'title spelled differently' : 'different titles' };
}

// 0–1 for two names, or null when either is blank (a blank rules nothing
// out). Word order is ignored; an initial matches the name it starts.
function nameSimilarity(x, y) {
  const a = dupAuthorKey(x).split(' ').filter(Boolean), b = dupAuthorKey(y).split(' ').filter(Boolean);
  if (!a.length || !b.length) return null;
  if (a.join(' ') === b.join(' ')) return 1;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  const pool = [...long];
  let sum = 0;
  for (const w of short) {
    let best = 0, at = -1;
    pool.forEach((v, i) => {
      const s = v === w ? 1 : (w.length === 1 && v[0] === w) || (v.length === 1 && w[0] === v) ? 0.9 : editRatio(w, v);
      if (s > best) { best = s; at = i; }
    });
    if (at >= 0 && best >= 0.75) { sum += best; pool.splice(at, 1); }
  }
  return (sum / short.length) * (short.length === long.length ? 1 : 0.9);
}

// { score: 0–100, why: [reasons] } for two records of the same kind.
function dupScore(kind, a, b) {
  const out = (score, why) => ({ score: Math.round(Math.max(0, Math.min(100, score))), why: why.filter(Boolean) });
  if (kind === 'books') {
    const ib = bookIsbns(b), ab = bookAsins(b);
    if ([...bookIsbns(a)].some(x => ib.has(x))) return out(100, ['same ISBN']);
    if ([...bookAsins(a)].some(x => ab.has(x))) return out(100, ['same ASIN']);
  }
  if (kind === 'media' && (a.type || 'movie') !== (b.type || 'movie')) return out(0, []);
  if (kind === 'wishlist' && (a.type || 'book') !== (b.type || 'book')) return out(0, []);
  if (kind === 'media' && a.tmdbId != null && b.tmdbId != null && String(a.tmdbId) === String(b.tmdbId)) return out(100, ['same TMDb id']);
  if (sameRecord(kind, a, b)) {
    const why = [];
    if (dupTitleKey(fullTitle(a)) === dupTitleKey(fullTitle(b)) && fullTitle(a).trim() !== fullTitle(b).trim()) why.push('title written differently');
    if (kind === 'games' && dupTitleKey(a.title) !== dupTitleKey(b.title)) why.push('another edition');
    return out(100, why.length ? why : ['same title']);
  }
  const ta = kind === 'games' ? splitEdition(a.title).base : fullTitle(a), tb = kind === 'games' ? splitEdition(b.title).base : fullTitle(b);
  const t = dupTitleSimilarity(ta, tb);
  const why = [t.why];
  let score = t.score * 100;
  if (kind === 'books' || kind === 'wishlist') {
    const n = nameSimilarity(kind === 'books' ? a.author : a.creator, kind === 'books' ? b.author : b.creator);
    if (n !== null) {
      score = t.score * 70 + n * 30;
      if (n < 1) why.push(n >= 0.75 ? `${kind === 'books' ? 'author' : 'creator'} written differently` : `different ${kind === 'books' ? 'authors' : 'creators'}`);
      if (n < 0.75) score = Math.min(score, 60);
    } else score *= 0.95;
  } else {
    const ya = String(a.year || '').trim(), yb = String(b.year || '').trim();
    if (ya && yb && ya !== yb) { score *= 0.6; why.push('years differ'); }
  }
  return out(Math.min(score, 99), why);
}

function titleSortKey(title) {
  const t = String(title || '').trim();
  // A title that is nothing but an article still has to sort somewhere.
  return (t.replace(SORT_ARTICLE, '') || t).toLowerCase();
}

// Conventionally part of the surname rather than a middle name, and the
// reason "Ursula K. Le Guin" files under L rather than G. Deliberately
// excludes Mac/Mc/O/St: those are far more often the start of a surname
// ("Mac Barnett") than a separate particle.
const NAME_PARTICLES = new Set([
  'van', 'von', 'de', 'del', 'della', 'di', 'da', 'dos', 'du', 'des',
  'la', 'le', 'les', 'den', 'der', 'ten', 'ter', 'bin', 'ibn', 'al',
  'af', 'av', 'zu', 'ze', 'op',
]);

const NAME_SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'phd', 'md', 'esq']);

// "Frank Herbert" files under H. The author field doubles as a comma-joined
// list of several authors, so only the first one decides the order — which
// also means a name already typed inverted ("Herbert, Frank") files
// correctly, since the text before the comma is the surname either way.
function authorSortKey(author) {
  const first = String(author || '').split(',')[0].trim();
  if (!first) return '';

  const parts = first.split(/\s+/);
  while (parts.length > 1 &&
         NAME_SUFFIXES.has(parts[parts.length - 1].toLowerCase().replace(/[.]/g, ''))) {
    parts.pop();
  }
  if (parts.length < 2) return first.toLowerCase();

  // Walk back over any particles so they travel with the surname.
  let i = parts.length - 1;
  while (i > 0 && NAME_PARTICLES.has(parts[i - 1].toLowerCase())) i--;

  return `${parts.slice(i).join(' ')}, ${parts.slice(0, i).join(' ')}`.toLowerCase();
}


// ─── DATA NORMALIZATION ───────────────────────────────────────────────

// Unique numeric id — Date.now() alone can collide when two items are
// created in the same millisecond (rapid saves, batch normalization).
let _lastIssuedId = 0;
function newId() {
  const id = Math.max(Date.now(), _lastIssuedId + 1);
  _lastIssuedId = id;
  return id;
}

function hasValidId(raw) {
  return (typeof raw === 'number' && Number.isFinite(raw))
      || (typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(+raw));
}

// Ids are interpolated into inline onclick handlers and compared with ===,
// so they must be finite numbers. Numeric strings are coerced; anything
// else gets a fresh id.
function normalizeId(raw) {
  return hasValidId(raw) ? +raw : newId();
}

// When a book was finished, to the month: "YYYY-MM". Deliberately no day — a
// reading log, not a diary. A full date ("2025-06-14") is cut back to its
// month; anything unparseable, or a month that cannot have happened yet beyond
// next year, is dropped rather than shown wrong.
function normalizeFinished(raw) {
  const m = String(raw || '').trim().match(/^(\d{4})-(\d{1,2})(?:$|-)/);
  if (!m) return '';
  const year = +m[1], month = +m[2];
  if (year < 1900 || year > new Date().getFullYear() + 1 || month < 1 || month > 12) return '';
  return `${m[1]}-${String(month).padStart(2, '0')}`;
}

// "Jun 2025", in the reader's own month names. One formatter, made on first
// use: toLocaleDateString builds a new one on every call, which made "What
// to read next" take a third of a second over a big library.
let _monthYearFmt = null;
function finishedLabel(f) {
  if (!f) return '';
  const [y, m] = f.split('-').map(Number);
  _monthYearFmt ||= new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' });
  return _monthYearFmt.format(new Date(y, m - 1, 1));
}

// ─── book copies ──────────────────────────────────────────────────────
const BOOK_COPY_FORMATS = ['physical', 'ebook', 'audio'];
// What other apps call the formats (Audiobookshelf exports "audiobook",
// Goodreads "Hardcover", Calibre "EPUB"…): read as one of the three.
const BOOK_FORMAT_ALIAS = {
  audiobook: 'audio', audiobooks: 'audio', 'audio book': 'audio', audible: 'audio', mp3: 'audio', m4b: 'audio', 'audio cd': 'audio', audio_cd: 'audio',
  'e-book': 'ebook', ebooks: 'ebook', kindle: 'ebook', 'kindle edition': 'ebook', epub: 'ebook', pdf: 'ebook', digital: 'ebook',
  print: 'physical', paper: 'physical', hardcover: 'physical', hardback: 'physical', paperback: 'physical', 'mass market paperback': 'physical',
};
const bookFormat = f => { const k = String(f || '').trim().toLowerCase(); return BOOK_FORMAT_ALIAS[k] || k; };
const cleanIsbn = v => String(v == null ? '' : v).replace(/[^0-9Xx]/g, '').toUpperCase();
const cleanAsin = v => String(v == null ? '' : v).replace(/[^0-9A-Za-z]/g, '').toUpperCase();
const cleanNarrator = v => (Array.isArray(v) ? v.map(String).map(x => x.trim()).filter(Boolean).join(', ') : String(v == null ? '' : v).trim());

// A record from before copies: one copy per format. Its single ISBN goes to
// the print copy (else the e-book, else the first); its ASIN to the
// audiobook (Audible), else the e-book (Kindle), else the first; its narrator
// to the audiobook.
function legacyBookCopies(b, formats) {
  const copies = [...new Set(formats.map(bookFormat))].filter(f => BOOK_COPY_FORMATS.includes(f)).map(format => ({ format }));
  const pick = order => copies.find(c => c.format === order[0]) || copies.find(c => c.format === order[1]) || copies[0];
  if (copies.length) {
    if (b.isbn) pick(['physical', 'ebook']).isbn = b.isbn;
    if (b.asin) pick(['audio', 'ebook']).asin = b.asin;
    const audio = copies.find(c => c.format === 'audio');
    if (audio && b.narrator) audio.narrator = b.narrator;
  }
  return copies;
}

function normalizeBookCopies(b, legacyFormats) {
  const raw = Array.isArray(b.copies) ? b.copies : legacyBookCopies(b, legacyFormats);
  const out = [], used = new Set(), n = {};
  for (const c of raw) {
    if (!c || typeof c !== 'object') continue;
    const format = bookFormat(c.format);
    if (!BOOK_COPY_FORMATS.includes(format)) continue;
    n[format] = (n[format] || 0) + 1;
    let id = copyText(c.id, 40) || `${format}-${n[format]}`;
    while (used.has(id)) id += 'x';
    used.add(id);
    const copy = { id, format };
    const isbn = cleanIsbn(c.isbn), asin = cleanAsin(c.asin);
    if (isbn) copy.isbn = isbn;
    if (asin) copy.asin = asin;
    // Who reads it: an audiobook's alone.
    const narrator = format === 'audio' ? cleanNarrator(c.narrator) : '';
    if (narrator) copy.narrator = narrator;
    for (const k of ['edition', 'set', 'note']) { const v = copyText(c[k]); if (v) copy[k] = v; }
    out.push(copy);
  }
  return out;
}

// The title-level fields older code reads: formats in order, the print
// ISBN first, the audiobook's ASIN first, and every audiobook narrator.
function bookFieldsFromCopies(copies) {
  const first = (k, pref) => (copies.find(c => c.format === pref && c[k]) || copies.find(c => c[k]) || {})[k] || '';
  return {
    formats: [...new Set(copies.map(c => c.format))],
    isbn: first('isbn', 'physical'),
    asin: first('asin', 'audio'),
    narrator: [...new Set(copies.filter(c => c.narrator).flatMap(c => c.narrator.split(',').map(x => x.trim())))].join(', '),
  };
}
// What the old title-level fields used to say, from the copies. Nothing
// stores these any more; every reader asks here.
const formatsOf = r => [...new Set((r.copies || []).map(c => c.format).filter(Boolean))];
// The "Most copies" sort on Books, Movies & TV and Games: every copy counts,
// whatever its format, and equal counts go by title.
const byCopies = (a, b) => (b.copies || []).length - (a.copies || []).length ||
  titleSortKey(a.title).localeCompare(titleSortKey(b.title));
const platformsOf = g => gamePlatformsFromCopies(g.copies || []);
const bookNarrator = b => bookFieldsFromCopies(b.copies || []).narrator;
const bookAsin = b => bookFieldsFromCopies(b.copies || []).asin;
// Every ISBN / ASIN a book holds, for duplicate detection and scan lookup.
// (A draft from a form may carry a bare isbn / asin too.)
// While Find duplicates scans (withDupMemo), each record's sets are made once.
let _dupIdMemo = null;
const dupMemoized = (tag, b, make) => {
  if (!_dupIdMemo || !b || typeof b !== 'object') return make();
  let m = _dupIdMemo.get(b);
  if (!m) _dupIdMemo.set(b, m = {});
  return m[tag] || (m[tag] = make());
};
function withDupMemo(fn) {
  const outer = _dupIdMemo;
  _dupIdMemo = outer || new WeakMap();
  try { return fn(); } finally { _dupIdMemo = outer; }
}
const bookIsbns = b => dupMemoized('isbn', b, () => new Set([...(b.copies || []).map(c => cleanIsbn(c.isbn)), cleanIsbn(b.isbn)].filter(Boolean)));
const bookAsins = b => dupMemoized('asin', b, () => new Set([...(b.copies || []).map(c => cleanAsin(c.asin)), cleanAsin(b.asin)].filter(Boolean)));

// The arranged reading orders a book can hold a place in, one field each so
// two devices arranging different orders never overwrite each other (per-field
// sync stamps). Publication order is worked out, never stored.
// `customOrders` holds a place in each named custom order, { name: place };
// `customOrder` is the one place a book held before orders had names (the
// order "Custom"), read until the arranger next writes the book.
// `orderGaps` holds the rows for books not in the library (a missing book
// kept in its place), by order: { 'chrono' | 'custom:<name>': [{ place, title, wish? }] },
// wish the id of the wishlist item it stands for.
const READING_ORDER_FIELDS = ['chronoOrder', 'customOrder', 'customOrders', 'orderGaps'];

// { name: place } with tidy names and positive places, keys sorted (sync
// compares a field as JSON) -> null when none.
function normalizeCustomOrders(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  for (const [k, p] of Object.entries(v)) {
    const name = seriesText(k).slice(0, 60), n = Number(p);
    if (name && p != null && p !== '' && Number.isFinite(n) && n > 0) out[name] = n;
  }
  const keys = Object.keys(out).sort();
  return keys.length ? Object.fromEntries(keys.map(k => [k, out[k]])) : null;
}

// { order: [{ place, title }] } with known order keys, positive places, tidy
// titles, each list by place and keys sorted -> null when none.
function normalizeOrderGaps(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  for (const [k, list] of Object.entries(v)) {
    const key = k === 'chrono' ? k : k.startsWith('custom:') && seriesText(k.slice(7)) ? 'custom:' + seriesText(k.slice(7)).slice(0, 60) : '';
    if (!key || !Array.isArray(list)) continue;
    const rows = list.filter(g => g && Number.isFinite(Number(g.place)) && Number(g.place) > 0)
      .map(g => ({ place: Number(g.place), title: String(g.title ?? '').trim().slice(0, 200),
        ...(Number.isFinite(Number(g.wish)) && Number(g.wish) > 0 ? { wish: Number(g.wish) } : {}) }));
    if (rows.length) out[key] = [...(out[key] || []), ...rows].sort((a, b) => a.place - b.place);
  }
  const keys = Object.keys(out).sort();
  return keys.length ? Object.fromEntries(keys.map(k => [k, out[k]])) : null;
}

function normalizeBook(b) {
  const author = Array.isArray(b.author)
    ? b.author.join(', ')
    : (b.author || '').replace(/[;,\s]+$/, '');

  const status = ({ 'want to read': 'want', 'reading': 'reading', 'read': 'read' }[b.status]
    || b.status
    || 'want');

  const formats = Array.isArray(b.formats) ? b.formats
    : b.formats              ? [b.formats]
    : Array.isArray(b.format) ? b.format
    : b.format               ? [b.format]
    : ['physical'];

  // Renamed from `tags`, which is still read so that older exports, older
  // repo files and a device running an older copy of this page all keep
  // working. Only the new name is ever written.
  const raw = b.genre != null ? b.genre : b.tags;
  const genre = Array.isArray(raw) ? raw.map(String)
    : (raw && typeof raw === 'string')
      ? raw.split(',').map(t => t.trim()).filter(Boolean)
    : [];

  const title  = b.title  != null ? String(b.title)  : '';
  // Optional, and only ever added: a title that already carries its subtitle
  // ("Dune: Deluxe Edition") is left as it is.
  const subtitle = b.subtitle != null ? String(b.subtitle).trim() : '';
  // When it was first published (a year, as typed): the series' publication order.
  const year = b.year != null ? String(b.year).trim() : '';
  const series = seriesText(b.series);
  const subseries = series ? seriesText(b.subseries) : '';
  const subsubseries = subseries ? seriesText(b.subsubseries) : '';
  // What you hold: one copy per edition — its format, and the identifiers
  // and narrator that belong to that edition rather than to the book.
  let copies = normalizeBookCopies(b, formats);
  // Repair: an Audiobookshelf import from before "audiobook" was understood
  // lost its format and was left with no copy. Its cover still points at
  // Audiobookshelf, so it is an audiobook.
  if (!copies.length && Array.isArray(b.copies) && /^\/api\/items\//.test(String(b.coverUrl || ''))) copies = [{ id: 'audio-1', format: 'audio' }];
  // Kept only while the book is Read, like a narrator only while it is an audiobook.
  const finished = status === 'read' ? normalizeFinished(b.finished) : '';
  const stories = normalizeStories(b.stories);
  const _searchStr = searchFold([title, subtitle, author, series, subseries, subsubseries, finished, ...genre,
    ...stories.flatMap(st => [st.title, st.author, st.series]),
    ...copies.flatMap(c => [c.isbn, c.asin, c.narrator, c.edition, c.set])].filter(Boolean).join(' '));

  // Clamp rating to 0–5; out-of-range values (e.g. from imported JSON) cause
  // '★'.repeat(5 - rating) to throw a RangeError with a negative count.
  const rating = Number.isFinite(+b.rating) ? Math.max(0, Math.min(5, Math.round(+b.rating))) : 0;

  const book = dropEmpty(applyLinks({
    ...b, id: normalizeId(b.id), title, subtitle, year, series, subseries, subsubseries, author, finished, status, genre, rating, _searchStr,
  }, b.links));
  // Copies are the record — kept even when empty, since a book with no
  // `copies` at all reads as one from before them (and becomes Physical).
  // The old title-level fields are only read, to migrate.
  book.copies = copies;
  if (stories.length) book.stories = stories; else delete book.stories;
  for (const k of ['formats', 'format', 'isbn', 'asin', 'narrator']) delete book[k];
  delete book.tags;   // the spread carried the old name in; only `genre` is stored
  // Only a book in a series can carry its series's ignored gaps — its own
  // series, or one a story of it that is a whole book sits in.
  const ignoredGaps = series || stories.some(st => st.book && st.series) ? normalizeIgnoredGaps(b.ignoredGaps) : [];
  if (ignoredGaps.length) book.ignoredGaps = ignoredGaps; else delete book.ignoredGaps;
  // A book's place in its series' arranged reading orders (js/app/reading-orders.js):
  // only while it is in a series, only a positive number.
  for (const k of ['chronoOrder', 'customOrder']) {
    const n = Number(b[k]);
    if (series && b[k] != null && b[k] !== '' && Number.isFinite(n) && n > 0) book[k] = n; else delete book[k];
  }
  const named = series ? normalizeCustomOrders(b.customOrders) : null;
  if (named) book.customOrders = named; else delete book.customOrders;
  const gaps = series ? normalizeOrderGaps(b.orderGaps) : null;
  if (gaps) book.orderGaps = gaps; else delete book.orderGaps;
  return book;
}

// Normalize wishlist items — adds 'type' (default 'book') and unifies author/creator field
function normalizeWishlistItem(item) {
  return dropEmpty(applyLinks({
    ...item,
    id: normalizeId(item.id),
    type: item.type || 'book',
    title: item.title != null ? String(item.title) : '',
    creator: String(item.creator || item.author || ''),
    notes: item.notes != null ? String(item.notes) : '',
    ...(item.isbn != null ? { isbn: String(item.isbn) } : {}),
  }, item.links));
}

// Normalize video game items — same coercion as normalizeMediaItem, with
// platform standing in for type. No whitelist on platform, matching how
// media's own type is handled: an unrecognised value passes through rather
// than being rejected, since a future console is a config change away.
// How a copy is held. PS Plus is not a kind of "digital": a purchased
// download stays yours, a Plus copy is only there while the subscription is,
// and telling those apart is the whole point of recording it.
const GAME_FORMATS = ['physical', 'digital', 'ps-plus', 'subscription'];
const GAME_FORMAT_ICON  = { physical: '\u{1F4C0}', digital: '\u{1F4BE}', 'ps-plus': '➕️', subscription: '\u{1F501}' };
const GAME_FORMAT_LABEL = { physical: 'Physical', digital: 'Digital', 'ps-plus': 'PS Plus', subscription: 'Subscription' };
const PS_PLATFORMS = new Set(['ps3', 'ps4', 'ps5']);
// How a copy is held, in the copies editor. A PS Plus copy is a subscription
// copy whose store is ps-plus; the derived `platforms` still says 'ps-plus'.
const GAME_COPY_FORMATS = ['physical', 'digital', 'subscription'];
// On PlayStation the only subscription is PS Plus, so the format menu says so
// and the copy's store is set to it; no service picker.
const copyFormatLabel = (f, platform) =>
  f === 'subscription' && PS_PLATFORMS.has(platform) ? 'PlayStation Plus' : GAME_FORMAT_LABEL[f];

// The platforms the form offers first. Any other value (a Switch, say) is
// typed in once and then offered like these, from the data.
const GAME_PLATFORMS = ['pc', 'ps2', 'ps3', 'ps4', 'ps5', 'xbox'];
const GAME_PLATFORM_LABEL = { pc: 'PC', ps2: 'PS2', ps3: 'PS3', ps4: 'PS4', ps5: 'PS5', xbox: 'Xbox', steam: 'Steam' };
// A typed platform is stored lowercased; shown with capitals ("switch" -> "Switch").
const platformLabel = p => GAME_PLATFORM_LABEL[p] || String(p || '').replace(/(^|\s)\S/g, c => c.toUpperCase());

// PC stores and launchers, and subscription services. A typed name matches a
// key, label, badge or alias (by textKey); anything else is kept as typed.
const GAME_STORES = [
  { key: 'steam',     label: 'Steam',            badge: 'Steam',      aliases: [] },
  { key: 'epic',      label: 'Epic Games Store', badge: 'Epic',       aliases: ['epic', 'egs', 'epic games'] },
  { key: 'ea',        label: 'EA app',           badge: 'EA',         aliases: ['ea', 'ea games', 'origin', 'ea desktop'] },
  { key: 'ubisoft',   label: 'Ubisoft Connect',  badge: 'Ubisoft',    aliases: ['uplay', 'ubisoft', 'ubisoft store'] },
  { key: 'battlenet', label: 'Battle.net',       badge: 'Battle.net', aliases: ['battlenet', 'blizzard'] },
  { key: 'rsi',       label: 'RSI',              badge: 'RSI',        aliases: ['roberts space industries', 'star citizen'] },
];
const GAME_SUBSCRIPTIONS = [
  { key: 'ps-plus',      label: 'PlayStation Plus', badge: 'PS Plus',      aliases: ['ps plus', 'psplus', 'playstation plus'] },
  { key: 'game-pass',    label: 'Game Pass',        badge: 'Game Pass',    aliases: ['gamepass', 'xbox game pass', 'pc game pass'] },
  { key: 'ea-play',      label: 'EA Play',          badge: 'EA Play',      aliases: ['eaplay', 'ea access'] },
  { key: 'ubisoft-plus', label: 'Ubisoft+',         badge: 'Ubisoft+',     aliases: ['ubisoft plus', 'uplay plus', 'uplay+'] },
  { key: 'prime-gaming', label: 'Prime Gaming',     badge: 'Prime Gaming', aliases: ['prime', 'amazon prime gaming'] },
];
const ALL_GAME_STORES = [...GAME_STORES, ...GAME_SUBSCRIPTIONS];
const STORE_BY_ALIAS = new Map();
for (const s of ALL_GAME_STORES) for (const a of [s.key, s.label, s.badge, ...s.aliases]) STORE_BY_ALIAS.set(textKey(a), s.key);

function normalizeStore(raw) {
  const v = String(raw == null ? '' : raw).trim();
  if (!v) return '';
  return STORE_BY_ALIAS.get(textKey(v)) || v.slice(0, 40);
}
const gameStore = key => ALL_GAME_STORES.find(s => s.key === key);
const storeLabel = key => (gameStore(key) || {}).label || key || '';
const storeBadge = key => (gameStore(key) || {}).badge || key || '';

// Which formats can describe a copy on this platform (the old per-platform chips).
const formatsFor = platform => PS_PLATFORMS.has(platform)
  ? GAME_FORMATS.filter(f => f !== 'subscription') : GAME_FORMATS.filter(f => f !== 'ps-plus');

// One platform, and how the game is held *on that platform* (the legacy
// `platforms` shape, still read for migration and still written, derived).
function normalizePlatformEntry(raw) {
  const platform = String((raw && raw.platform) || '').trim().toLowerCase();
  if (!platform) return null;
  const list = Array.isArray(raw.formats) ? raw.formats : raw.formats ? [raw.formats] : [];
  const formats = [...new Set(list.map(f => String(f).trim().toLowerCase()))]
    .filter(f => GAME_FORMATS.includes(f))
    .filter(f => f !== 'ps-plus' || PS_PLATFORMS.has(platform));
  return { platform, formats };
}

function legacyGamePlatforms(g) {
  if (Array.isArray(g.platforms)) {
    const out = [], seen = new Set();
    for (const raw of g.platforms) {
      const entry = normalizePlatformEntry(raw);
      if (!entry || seen.has(entry.platform)) continue;
      seen.add(entry.platform);
      out.push(entry);
    }
    return out;
  }
  const legacy = normalizePlatformEntry({ platform: g.platform, formats: g.formats });
  return legacy ? [legacy] : [];
}

// One copy per platform × format for a record saved before copies; a platform
// with no format is one copy with none. Legacy Steam is a PC copy from Steam,
// legacy PS Plus a subscription copy from ps-plus.
function legacyGameCopies(g) {
  const out = [];
  for (const p of legacyGamePlatforms(g)) {
    const platform = p.platform === 'steam' ? 'pc' : p.platform;
    const base = p.platform === 'steam' ? { store: 'steam' } : {};
    if (!p.formats.length) out.push({ platform, ...base });
    for (const f of p.formats) {
      out.push(f === 'ps-plus' ? { platform, format: 'subscription', store: 'ps-plus' } : { platform, format: f, ...base });
    }
  }
  return out;
}

function normalizeGameCopies(g) {
  const raw = Array.isArray(g.copies) ? g.copies : legacyGameCopies(g);
  const out = [], used = new Set(), n = {};
  for (const c of raw) {
    if (!c || typeof c !== 'object') continue;
    let platform = String(c.platform || '').trim().toLowerCase().slice(0, 40);
    let format = String(c.format || '').trim().toLowerCase();
    let store = normalizeStore(c.store);
    if (platform === 'steam') { platform = 'pc'; store = store || 'steam'; }
    if (format === 'ps-plus') { format = 'subscription'; store = store || 'ps-plus'; }
    if (!GAME_COPY_FORMATS.includes(format)) format = '';
    if (!platform) continue;
    const prefix = format || platform;
    n[prefix] = (n[prefix] || 0) + 1;
    let id = copyText(c.id, 40) || `${prefix}-${n[prefix]}`;
    while (used.has(id)) id += 'x';
    used.add(id);
    const copy = { id, platform };
    if (format) copy.format = format;
    if (store && (platform === 'pc' || format === 'subscription')) copy.store = store;
    const opensIn = platform === 'pc' ? normalizeStore(c.opensIn) : '';
    if (opensIn && opensIn !== copy.store) copy.opensIn = opensIn;
    for (const k of ['edition', 'set', 'note']) { const v = copyText(c[k]); if (v) copy[k] = v; }
    out.push(copy);
  }
  return out;
}

// The `platforms` every other part of the app reads, from the copies: grouped
// by platform, subscription written as ps-plus on PlayStation.
function gamePlatformsFromCopies(copies) {
  const by = new Map();
  for (const c of copies) {
    if (!by.has(c.platform)) by.set(c.platform, []);
    const f = c.format === 'subscription' && PS_PLATFORMS.has(c.platform) ? 'ps-plus' : c.format;
    if (f && !by.get(c.platform).includes(f)) by.get(c.platform).push(f);
  }
  return [...by].map(([platform, formats]) => ({ platform, formats }));
}

// Platforms and stores to offer: presets, then whatever the data holds.
function knownGamePlatforms(list = videoGames) {
  const extra = new Set();
  for (const g of list) for (const c of g.copies || []) if (!GAME_PLATFORMS.includes(c.platform)) extra.add(c.platform);
  return [...GAME_PLATFORMS, ...[...extra].sort()];
}
function knownGameStores(list = videoGames) {
  const extra = new Map();
  for (const g of list) for (const c of g.copies || []) for (const s of [c.store, c.opensIn]) {
    if (s && !gameStore(s) && !extra.has(textKey(s))) extra.set(textKey(s), s);
  }
  return [...extra.values()].sort();
}
// Stores of PC copies, presets first: the Store filter and stats tiles.
function pcStoresInUse(list = videoGames) {
  const used = new Set();
  for (const g of list) for (const c of g.copies || []) if (c.platform === 'pc' && c.store) used.add(c.store);
  return [...GAME_STORES.map(s => s.key).filter(k => used.has(k)), ...[...used].filter(k => !gameStore(k)).sort()];
}
const gameHasPcStore = (g, store) => (g.copies || []).some(c => c.platform === 'pc' && c.store === store);

// Add-ons for a game: expansions, season passes, DLC packs. Each is a name and
// whether it is owned — a game you own with one pack bought and another
// still on your list is the ordinary case, so a bare list of names would lose
// the part that matters. Owned is the default: the usual reason to type one in
// is that you have it, and a missing flag should not quietly downgrade it.
function normalizeGameDlc(raw, copyIds = null) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const d of raw) {
    // A plain string is accepted too, so a hand-edited file can just list names.
    const name = String(d && typeof d === 'object' ? d.name : d || '').trim();
    const key = textKey(name);
    if (!name || seen.has(key)) continue;
    seen.add(key);
    const entry = { name, owned: !(d && typeof d === 'object' && d.owned === false) };
    // "Came with this copy": only while that copy is still on the record.
    const via = d && typeof d === 'object' && d.via ? String(d.via) : '';
    if (via && (!copyIds || copyIds.has(via))) entry.via = via;
    out.push(entry);
  }
  return out;
}

function normalizeVideoGame(g) {
  const genre = Array.isArray(g.genre) ? g.genre.map(String)
    : (g.genre && typeof g.genre === 'string')
      ? g.genre.split(',').map(x => x.trim()).filter(Boolean)
    : [];

  const game = dropEmpty(applyLinks({
    ...g,
    id: normalizeId(g.id),
    title: g.title != null ? String(g.title) : '',
    status: g.status || 'want',
    series: seriesText(g.series),
    subseries: seriesText(g.series) ? seriesText(g.subseries) : '',
    subsubseries: seriesText(g.series) && seriesText(g.subseries) ? seriesText(g.subsubseries) : '',
    genre,
    rating: Number.isFinite(+g.rating) ? Math.max(0, Math.min(5, Math.round(+g.rating))) : 0,
    ...(g.coverUrl != null ? { coverUrl: String(g.coverUrl) } : {}),
  }, g.links));
  // `copies` is the record; the old `platforms` (and before it `platform`
  // and `formats`) are only read, to migrate (platformsOf() derives them).
  if (!game.series) delete game.series;   // books always carry one; films and games only when set
  const copies = normalizeGameCopies(g);
  game.copies = copies;
  delete game.platforms;
  delete game.platform;
  delete game.formats;
  // Only stored when there is something to store: most games have none, and an
  // empty `dlc: []` on every record would be churn in the data repo.
  const dlc = normalizeGameDlc(g.dlc, new Set(copies.map(c => c.id)));
  if (dlc.length) game.dlc = dlc; else delete game.dlc;
  return game;
}

// The Movies & TV formats. Icons shared by the card, the list row, the filter
// pills and the form's edition rows, so they cannot drift apart.
const MEDIA_FORMAT_ICON  = { bluray: '\u{1F94F}', dvd: '\u{1F4BF}', digital: '\u{1F4BB}', streaming: '\u{1F4E1}' };
const MEDIA_FORMAT_LABEL = { bluray: 'Blu-ray', dvd: 'DVD', digital: 'Digital', streaming: 'Streaming' };
// A copy you hold can be a particular edition; a stream cannot.
const EDITION_FORMATS = ['bluray', 'dvd', 'digital'];

// Format -> edition name, e.g. { dvd: '"Don\'t Call Me Shirley!" Edition' }.
// Only for formats the item actually has: unticking DVD takes its edition
// with it rather than leaving a note about a copy that is no longer listed.
function normalizeEditions(raw, formats) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const f of formats) {
    if (!EDITION_FORMATS.includes(f)) continue;
    const v = raw[f] == null ? '' : String(raw[f]).trim().slice(0, 120);
    if (v) out[f] = v;
  }
  return out;
}

// Owned season numbers: whole, positive, unique, ascending.
function normalizeSeasons(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= 999))].sort((a, b) => a - b);
}

// "Season 1", "Seasons 1–3, 5", with "of 8" when the total is known, and
// "All 8 seasons" when every one is owned.
// [1, 2, 3, 5] -> "1–3, 5". Input ascending. `prefix` goes before each run
// ("#" for series numbers: "#1–3, #5").
function compressRanges(nums, prefix = '') {
  const runs = [];
  for (const n of nums) {
    const last = runs[runs.length - 1];
    if (last && n === last[1] + 1) last[1] = n; else runs.push([n, n]);
  }
  return runs.map(([a, b]) => a === b ? `${prefix}${a}` : `${prefix}${a}\u2013${prefix}${b}`).join(', ');
}

function seasonsText(seasons, count) {
  if (!seasons || !seasons.length) return '';
  if (count && seasons.length === count && seasons[seasons.length - 1] === count)
    return count === 1 ? 'The only season' : `All ${count} seasons`;
  return `${seasons.length === 1 ? 'Season' : 'Seasons'} ${compressRanges(seasons)}${count ? ` of ${count}` : ''}`;
}

// Normalize media items — coerces every field the render/sort/search paths
// call string or array methods on, so malformed imports can't freeze the tab
// ─── COPIES (Movies & TV) ────────────────────────────────────────────
// One record per title; what you hold is a list of copies — two Blu-ray
// editions, or one copy that came in a box set. `copies` is the source of
// truth; the old `formats` / `editions` are only read, to migrate.
const MEDIA_COPY_FORMATS = ['bluray', 'dvd', 'digital', 'streaming'];
const COPY_TEXT_MAX = 120;

// Keeps the place after a copies editor repaints. On a touch screen, focusing
// a <select> opens its picker again (iPhone and iPad Safari do), so the menu
// just chosen from would pop straight back up: there, a select is left
// unfocused. A keyboard or mouse user still lands back where they were.
const touchScreen = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
function focusField(el) {
  if (!el) return;
  if (el.tagName === 'SELECT' && touchScreen()) return;
  el.focus();
}
const copyText = (v, max = COPY_TEXT_MAX) => (v == null ? '' : String(v).trim().slice(0, max));
const newCopyId = () => Math.random().toString(36).slice(2, 8);

// A record without `copies` (anything saved before them) becomes one copy per
// format, carrying that format's edition. Ids are derived — <format>-<n> in
// array order — so loading the same record twice gives the same JSON; a
// random id would make every record look changed on every load.
function normalizeMediaCopies(m, legacyFormats) {
  const raw = Array.isArray(m.copies) ? m.copies
    : legacyFormats.map(f => ({ format: f, edition: m.editions && typeof m.editions === 'object' ? m.editions[f] : '' }));
  const out = [], used = new Set(), n = {};
  for (const c of raw) {
    if (!c || typeof c !== 'object') continue;
    const format = copyText(c.format, 40);
    n[format] = (n[format] || 0) + 1;
    let id = copyText(c.id, 40) || `${format || 'copy'}-${n[format]}`;
    while (used.has(id)) id += 'x';
    used.add(id);
    const copy = { id, format };
    const edition = format === 'streaming' ? '' : copyText(c.edition);
    if (edition) copy.edition = edition;
    const set = copyText(c.set);
    if (set) copy.set = set;
    const note = copyText(c.note, 200);
    if (note) copy.note = note;
    // TV: which seasons this copy holds (a box of S1–3, a digital S4).
    const seasons = m.type === 'tv' ? normalizeSeasons(c.seasons) : [];
    if (seasons.length) copy.seasons = seasons;
    out.push(copy);
  }
  // Seasons recorded before copies had their own: they move onto the first
  // copy, once, so the title's owned seasons stay what they were.
  if (m.type === 'tv' && out.length && !out.some(c => c.seasons)) {
    const legacy = normalizeSeasons(m.seasons);
    if (legacy.length) out[0].seasons = legacy;
  }
  return out;
}

// The seasons a title holds: every copy's, together.
const copySeasons = copies => [...new Set(copies.flatMap(c => c.seasons || []))].sort((a, b) => a - b);

// What the derived fields say for a list of copies.
const copyFormats = copies => [...new Set(copies.map(c => c.format).filter(Boolean))];
function copyEditions(copies) {
  const out = {};
  for (const c of copies) if (c.edition && EDITION_FORMATS.includes(c.format) && !out[c.format]) out[c.format] = c.edition;
  return out;
}

function normalizeMediaItem(m) {
  const genre = Array.isArray(m.genre) ? m.genre.map(String)
    : (m.genre && typeof m.genre === 'string')
      ? m.genre.split(',').map(g => g.trim()).filter(Boolean)
    : [];

  const formats = Array.isArray(m.formats) ? m.formats.map(String)
    : m.formats ? [String(m.formats)]
    : [];

  const item = dropEmpty(applyLinks({
    ...m,
    id: normalizeId(m.id),
    title: m.title != null ? String(m.title) : '',
    type: m.type || 'movie',
    status: m.status === 'watching' ? 'watched' : (m.status || 'want'),
    series: seriesText(m.series),
    subseries: seriesText(m.series) ? seriesText(m.subseries) : '',
    subsubseries: seriesText(m.series) && seriesText(m.subseries) ? seriesText(m.subsubseries) : '',
    genre,
    rating: Number.isFinite(+m.rating) ? Math.max(0, Math.min(5, Math.round(+m.rating))) : 0,
    ...(m.posterUrl != null ? { posterUrl: String(m.posterUrl) } : {}),
    ...(m.tmdbId != null ? { tmdbId: m.tmdbId } : {}),
  }, m.links));

  // Copies are the record. The old `formats` and `editions` are read once, to
  // migrate a record from before copies, and no longer stored (formatsOf()).
  if (!item.series) delete item.series;
  const copies = normalizeMediaCopies(m, formats);
  if (copies.length) item.copies = copies; else delete item.copies;
  delete item.formats;
  delete item.editions;
  // Seasons belong to TV. A title switched to Movie drops them. With copies
  // they are derived: the union of what each copy holds.
  const seasons = item.type !== 'tv' ? [] : copies.length ? copySeasons(copies) : normalizeSeasons(m.seasons);
  if (seasons.length) item.seasons = seasons; else delete item.seasons;
  const count = Math.round(Number(m.seasonCount));
  if (item.type === 'tv' && count >= 1 && count <= 999) item.seasonCount = count; else delete item.seasonCount;
  return item;
}


// ─── HTML ESCAPE ─────────────────────────────────────────────────────
function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}



// ─── FILTER FACETS ────────────────────────────────────────────────────
// Every filter row (format, status, platform, store, type, genre…) holds two
// lists: values to show and values to hide. A tap cycles a value through
// show → hide → off, and any number can be on at once. An item passes when it
// matches one of the shown values (or none are chosen) and none of the hidden.
const newFacet = () => ({ in: [], out: [] });
const facetMark = (f, v) => (f.in.includes(v) ? 'in' : f.out.includes(v) ? 'out' : '');
const facetOn = f => f.in.length + f.out.length > 0;
const facetCount = f => f.in.length + f.out.length;
const facetPasses = (f, match) => (!f.in.length || f.in.some(match)) && !f.out.some(match);
const facetKey = f => `${f.in.join('\u0001')}\u0002${f.out.join('\u0001')}`;
function cycleFacet(f, v) {
  const m = facetMark(f, v);
  f.in = f.in.filter(x => x !== v);
  f.out = f.out.filter(x => x !== v);
  if (m === '') f.in.push(v);
  else if (m === 'in') f.out.push(v);
}
function clearFacet(f) { f.in = []; f.out = []; }
const hasGenre = (r, g) => (r.genre || []).some(x => textKey(x) === textKey(g));

// A pill for one value: highlighted while shown, struck through while hidden.
// `onclick` is the handler's JS (it cycles the value).
function facetPill(f, v, labelHtml, onclick) {
  const m = facetMark(f, v);
  const state = m === 'in' ? 'showing' : m === 'out' ? 'hiding' : 'off';
  return `<button type="button" class="pill${m === 'in' ? ' active' : m === 'out' ? ' excluded' : ''}" data-facet-value="${esc(v)}"
    aria-pressed="${m === 'in' ? 'true' : m === 'out' ? 'mixed' : 'false'}" title="Tap to show, again to hide, again to clear (${state})"
    onclick="${onclick}">${labelHtml}${m === 'out' ? '<span class="sr-only"> (hidden)</span>' : ''}</button>`;
}
// A whole row: "All" then a pill per [value, labelHtml]. `call` is the start
// of the tab's handler call up to the value, e.g. "setMediaFilter('format', ".
const facetPills = (f, options, call) =>
  facetAllPill(f, `${call}'all')`) + options.map(([v, l]) => facetPill(f, v, l, `${call}${jsArgCore(v)})`)).join('');
const jsArgCore = v => esc(JSON.stringify(v));
// The row's "All" pill: lit while nothing is chosen; a tap clears the row.
const facetAllPill = (f, onclick) =>
  `<button type="button" class="pill${facetOn(f) ? '' : ' active'}" data-facet-value="all" aria-pressed="${!facetOn(f)}" onclick="${onclick}">All</button>`;
