// book-search.js — the book form's lookup field: title/ISBN search
// against Open Library, and ASIN lookup against Audible/Audnexus.
// Split out of scanner.js.

// ─── OPEN LIBRARY SEARCH (book form) ──────────────────────────────────
// Keyless and CORS-enabled, so unlike the TMDb box this needs no setup.
// StoryGraph has no public API — every "storygraph-api" project is a scraper,
// which cannot run from a browser — so Open Library is the source here.

let _olResults = [];
let _olIndex   = -1;
let _olTimer   = null;
let _olSeq     = 0;

function olHint(msg, isError) {
  const el = document.getElementById('olHint');
  if (!el) return;
  el.textContent = msg || '';
  el.classList.toggle('hint-error', !!isError);
}

function closeOlAC() {
  const ac = document.getElementById('ol-ac');
  if (ac) ac.style.display = 'none';
  _olIndex = -1;
}

function isIsbnQuery(q) {
  const d = String(q).replace(/[^0-9Xx]/g, '');
  return (d.length === 10 || d.length === 13) && /^\d{9}[\dXx]$|^\d{13}$/.test(d);
}

// Audnexus validates ids as /B[\dA-Z]{9}|\d{9}(X|\d)/ — both forms Amazon
// uses for books. The second is an ISBN-10 serving as the product id, which
// is why a real Audible link can read .../pd/0593343050 with no B in sight.
const AUDIBLE_ID   = /^(?:B[0-9A-Z]{9}|\d{9}[\dX])$/i;
// A B-prefixed id is never an ISBN, so it needs no second opinion.
const AUDIBLE_ONLY = /^B[0-9A-Z]{9}$/i;

function bareId(q) {
  return String(q).replace(/[^0-9A-Za-z]/g, '').toUpperCase();
}

// Audible share links carry the id in the path, sometimes behind a title
// slug (/pd/Dune-Audiobook/B0036I54I6) and sometimes not (/pd/0593343050),
// with tracking parameters after it. Pulling it out beats making the user
// find it themselves.
// Kindle's Share puts it in the query instead (read.amazon.com/kp/kshare?asin=…
// &id=…), and a share sheet wraps the link in a sentence — so the first link
// in the text is the one read.
const AMAZON_HOSTS = /(?:^|\.)(?:audible|amazon)\.[a-z.]+$|^(?:www\.)?amzn\.com$/i;
// What Amazon's apps copy when a book is shared as a short link. It only
// redirects, and a browser page cannot follow a redirect to another origin.
const AMAZON_SHORT = /^(?:a\.co|amzn\.to|amzn\.eu|amzn\.asia|amzn\.in)$/i;

function linkHost(q) {
  try { return new URL(firstUrlIn(q) || String(q).trim()).hostname.toLowerCase(); } catch { return ''; }
}
const isShortAmazonLink = q => AMAZON_SHORT.test(linkHost(q));

// 'audible', 'kindle' (the Kindle reader's own links) or 'amazon' (a store
// page, which could be any edition), or null for anything else.
function amazonLinkKind(q) {
  const h = linkHost(q);
  if (!AMAZON_HOSTS.test(h)) return null;
  return /(?:^|\.)audible\./.test(h) ? 'audible' : /^read\.amazon\./.test(h) ? 'kindle' : 'amazon';
}

function asinFromUrl(q) {
  let u;
  try { u = new URL(firstUrlIn(q) || String(q).trim()); } catch { return null; }
  if (!AMAZON_HOSTS.test(u.hostname)) return null;
  for (const [k, v] of u.searchParams) if (/^asin$/i.test(k) && AUDIBLE_ID.test(v)) return v.toUpperCase();
  const segs = u.pathname.split('/').filter(Boolean);
  for (let i = segs.length - 1; i >= 0; i--) {
    if (AUDIBLE_ID.test(segs[i])) return segs[i].toUpperCase();
  }
  return null;
}

// Does this query reach Audible at all — on its own or alongside Open Library.
function isAsinQuery(q) {
  return !!asinFromUrl(q) || AUDIBLE_ID.test(bareId(q));
}

// Ten digits could be either a print ISBN or an Audible product id, and
// nothing about the number says which.
function isAmbiguousId(q) {
  return !asinFromUrl(q) && AUDIBLE_ID.test(bareId(q)) && !AUDIBLE_ONLY.test(bareId(q));
}

// Catalogues are per-region and an ASIN in one is usually absent from the
// others, so guess from the browser's locale rather than asking.
const AUDNEXUS_REGIONS = { GB: 'uk', CA: 'ca', AU: 'au', DE: 'de', FR: 'fr',
  JP: 'jp', IT: 'it', IN: 'in', ES: 'es', BR: 'br', US: 'us' };

function audnexusRegion() {
  const loc = (navigator.languages && navigator.languages[0]) || navigator.language || '';
  const country = (String(loc).split('-')[1] || '').toUpperCase();
  return AUDNEXUS_REGIONS[country] || 'us';
}

async function audnexusFetch(asin, region) {
  const res = await fetchWithTimeout(`${AUDNEXUS_BOOK_URL}/${encodeURIComponent(asin)}?region=${region}`);
  if (res.status === 404) return null;
  if (res.status === 429) throw new Error('Audible lookups are rate limited right now — try again in a minute.');
  if (!res.ok) throw new Error(`Audnexus error (HTTP ${res.status})`);
  return res.json();
}

// The app's series field is "Name #N", and Audnexus splits the two.
function audnexusSeries(book) {
  const s = book.seriesPrimary;
  if (!s || !s.name) return '';
  return s.position ? `${s.name} #${String(s.position).replace(/^Book\s*/i, '')}` : s.name;
}

async function lookupASIN(raw) {
  const asin = String(raw).replace(/[^0-9A-Za-z]/g, '').toUpperCase();
  const region = audnexusRegion();
  let book = await audnexusFetch(asin, region);
  // Not in the local catalogue: US is much the largest, so it is worth one
  // more request before reporting nothing.
  if (!book && region !== 'us') book = await audnexusFetch(asin, 'us');
  if (!book) return null;

  const authors = (book.authors || []).map(a => a.name).filter(Boolean);
  return {
    source: 'audible',
    title: String(book.title || ''),
    subtitle: book.subtitle ? String(book.subtitle).trim() : '',
    author: authors.join(', '),
    narrator: (book.narrators || []).map(n => n.name).filter(Boolean).join(', '),
    // The audiobook's release, not the book's first publication: a later
    // recording of an older book says the later year. Picking it asks Open
    // Library for the work's year (audibleFirstPublished).
    year: yearFromDate(book.releaseDate),
    coverUrl: book.image || '',
    isbn: book.isbn || '',
    asin: book.asin || asin,
    series: audnexusSeries(book),
    subjects: (book.genres || []).map(g => g && g.name).filter(Boolean),
  };
}

// A Kindle (or other Amazon) id in Open Library, which records Amazon ids on
// the editions it knows — patchy for Kindle-only books, so a miss is normal.
async function lookupAmazonId(asin) {
  const params = new URLSearchParams({ q: `id_amazon:${asin}`, limit: '3', fields: 'key,title,subtitle,author_name,first_publish_year,cover_i,isbn' });
  const res = await fetchWithTimeout(`${OPENLIBRARY_SEARCH_URL}?${params}`);
  if (!res.ok) throw new Error(`Open Library error (HTTP ${res.status})`);
  const d = ((await res.json()).docs || []).find(x => x.title);
  return d ? {
    source: 'ol', kindle: true, asin, title: String(d.title), subtitle: d.subtitle ? String(d.subtitle).trim() : '', author: (d.author_name || [])[0] || '',
    year: d.first_publish_year ? String(d.first_publish_year) : '',
    coverUrl: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : '', key: d.key || '',
  } : null;
}

// The Kindle app's Share → Copy gives a sentence, not just a link:
//   I think you might like this book: How to Defeat a Demon King in Ten Easy
//   Steps (Error: Hero Not Found Book 1) by Andrew Rowe https://www.amazon.com/dp/B0F2JFR6JF?ref_=…
// which already says the title, the series and its number, and the author —
// more than any catalogue is likely to know about a new Kindle-only book.
// -> { title, author, series } or null when the text is not that shape.
function parseShareText(q) {
  const url = firstUrlIn(q);
  if (!url) return null;
  let t = String(q).replace(url, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(/^(?:I think you might like|you might like|check out)[^:]{0,40}:\s*/i, '');
  const m = t.match(/^(.+)\s+by\s+(.+)$/i);        // the last " by": a title can hold one ("Led by Fire")
  if (!m) return null;
  let title = m[1].trim(), series = '';
  // "(Series Name Book 3)" at the end of the title — also "Name, Book 3", "Name #3", "Name Vol. 3".
  const sm = title.match(/^(.*?)\s*\(([^()]*?)\s*,?\s*(?:Book|Vol\.?|Volume|#)\s*(\d+(?:\.\d+)?)\)\s*$/i);
  if (sm && sm[1].trim() && sm[2].trim()) { title = sm[1].trim(); series = `${sm[2].trim()} #${sm[3]}`; }
  const author = m[2].trim().split(/\s*(?:,|&|\band\b)\s*/i).map(x => x.trim()).filter(Boolean).join(', ');
  return title && author ? { title, author, series } : null;
}

// A shared title is what the user named, so a catalogue only adds to it — a
// cover, a year, genres — and only when it is evidently the same book.
async function enrichShared(share, asin) {
  try {
    const byId = await lookupAmazonId(asin);
    if (byId) return byId;
  } catch { /* fall through to a title search */ }
  try {
    const hits = await searchOpenLibrary(share.title, share.author);
    const norm = x => String(x || '').toLowerCase().replace(/[^a-z0-9 ]+/g, '').replace(/\s+/g, ' ').trim();
    return hits.find(h => titleSimilarity(norm(h.title), norm(share.title)) >= 0.8) || null;
  } catch { return null; }
}

// The shapes a Kindle / Amazon link can come back as, best first. The
// reader's own links (read.amazon.*) are Kindle editions; a store page might
// be an audiobook, so Audible is asked too. Nothing found still gives one
// result that files the ASIN and link, so the share is not wasted.
async function lookupAmazonLink(id, kind, share) {
  if (share) {
    // Shared from the Kindle app: the text is the book. Ask a catalogue only for extras.
    const extra = await enrichShared(share, id) || {};
    return [{ source: 'ol', kindle: true, fromShare: true, asin: id, title: share.title, author: share.author,
      series: share.series, year: extra.year || '', coverUrl: extra.coverUrl || '', key: extra.key || '' }];
  }
  const asks = [lookupAmazonId(id)];
  if (kind !== 'kindle') asks.push(lookupASIN(id));
  const done = await Promise.allSettled(asks);
  const out = [];
  done.forEach(r => { if (r.status === 'fulfilled' && r.value) out.push(r.value); });
  if (out.length) return out;
  if (done.every(r => r.status === 'rejected')) throw done[0].reason;
  return [{ source: 'kindle', kindle: true, asin: id, title: '', author: '', stub: true }];
}

// A bare 10/13-digit query is an ISBN, so look it up directly rather than
// treating the digits as a title.
async function olSearch(query) {
  const q = query.trim();
  if (!q) return [];

  const fromUrl = asinFromUrl(q);
  const id = fromUrl || (AUDIBLE_ID.test(bareId(q)) ? bareId(q) : null);
  const kind = fromUrl ? amazonLinkKind(q) : null;
  if (fromUrl && kind !== 'audible') return lookupAmazonLink(fromUrl, kind, parseShareText(q));

  // A pasted link, or a B-prefixed id: Audible is the only thing it can mean.
  if (id && (fromUrl || AUDIBLE_ONLY.test(id))) {
    const book = await lookupASIN(id);
    return book ? [book] : [];
  }

  // ISBN-10 shaped: ask both and let the badges tell them apart. allSettled,
  // so one service being down cannot hide the other's answer.
  if (id) {
    const [aud, ol] = await Promise.allSettled([lookupASIN(id), lookupISBN(id)]);
    const out = [];
    if (aud.status === 'fulfilled' && aud.value) out.push(aud.value);
    if (ol.status === 'fulfilled' && ol.value) out.push({
      source: 'ol', title: ol.value.title, subtitle: ol.value.subtitle || '', author: ol.value.author, year: ol.value.year || '',
      coverUrl: ol.value.coverUrl || '', isbn: id, subjects: ol.value.subjects, series: ol.value.series || '',
    });
    if (out.length) return out;
    if (aud.status === 'rejected' && ol.status === 'rejected') throw aud.reason;
    return [];
  }

  if (isIsbnQuery(q)) {
    const isbn = q.replace(/[^0-9Xx]/g, '');
    const info = await lookupISBN(isbn);
    return info ? [{
      source: 'ol', title: info.title, subtitle: info.subtitle || '', author: info.author, year: info.year || '',
      coverUrl: info.coverUrl || '', isbn, subjects: info.subjects, series: info.series || '',
    }] : [];
  }

  const params = new URLSearchParams({
    q, limit: '8',
    fields: 'key,title,subtitle,author_name,first_publish_year,cover_i,isbn',
  });
  const res = await fetchWithTimeout(`${OPENLIBRARY_SEARCH_URL}?${params}`);
  if (!res.ok) throw new Error(`Open Library error (HTTP ${res.status})`);
  const data = await res.json();

  const mapped = (data.docs || []).map(d => ({
    source: 'ol',
    title: String(d.title || ''),
    subtitle: d.subtitle ? String(d.subtitle).trim() : '',
    author: (d.author_name || [])[0] || '',
    year: d.first_publish_year ? String(d.first_publish_year) : '',
    coverUrl: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : '',
    isbn: (d.isbn || [])[0] || '',
    key: d.key || '',          // "/works/OL…W": subjects are fetched from it on pick
  })).filter(d => d.title);

  // Same short-title problem TMDb has: promote an exact match.
  const nq = normalizeTitle(q);
  return mapped
    .map((r, i) => {
      const t = normalizeTitle(r.title);
      let score = (t === nq ? 10 : t.startsWith(nq) ? 2 : 0);
      score += titleSimilarity(nq, t) * 2 + Math.max(0, 1 - i * 0.05);
      return { r, score };
    })
    .sort((a, b) => b.score - a.score)
    .map(x => x.r);
}

// What the Kindle app copies is two lines — the sentence, then the link — and a
// one-line box deals with a pasted line break however its browser likes
// (some drop it, gluing the author to "https://…" so the link is lost). So a
// pasted line break becomes a space, and the lookup runs as if it were typed.
function olPaste(e) {
  const text = (e.clipboardData || window.clipboardData)?.getData('text') || '';
  if (!/[\r\n]/.test(text)) return;                  // one line: the browser's own paste is fine
  e.preventDefault();
  const el = e.target;
  el.setRangeText(text.replace(/\s*[\r\n]+\s*/g, ' ').trim(), el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, 'end');
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function olAC() {
  const input = document.getElementById('f-ol');
  const query = input.value.trim();
  clearTimeout(_olTimer);
  if (query.length < 2) { closeOlAC(); olHint(''); return; }

  _olTimer = setTimeout(async () => {
    const seq = ++_olSeq;
    if (isShortAmazonLink(query) && !asinFromUrl(query)) {
      closeOlAC(); _olResults = [];
      olHint("That is a short Amazon link (a.co, amzn.to), which can't be followed from here. In the Kindle app, open the book and choose Share, then Copy link — or paste the read.amazon.com link.", true);
      return;
    }
    const aKind = asinFromUrl(query) ? amazonLinkKind(query) : null;
    olHint(isAmbiguousId(query) ? 'Looking up on Audible and Open Library…'
         : aKind === 'kindle' || aKind === 'amazon' ? 'Looking up the Kindle book…'
         : isAsinQuery(query)     ? 'Looking up ASIN on Audible…'
         : isIsbnQuery(query)     ? 'Looking up ISBN…'
         : 'Searching…');
    try {
      const results = await olSearch(query);
      if (seq !== _olSeq) return;          // a newer keystroke already won
      _olResults = results;
      renderOlAC();
      olHint(results.length ? ''
        : isAmbiguousId(query) ? 'Not found on Audible or Open Library.'
        : isAsinQuery(query) && !asinFromUrl(query) ? `No Audible book with that ASIN (tried ${audnexusRegion()}${audnexusRegion() === 'us' ? '' : ' and us'}).`
        : isAsinQuery(query) && aKind === 'audible' ? `No Audible book with that ASIN (tried ${audnexusRegion()}${audnexusRegion() === 'us' ? '' : ' and us'}).`
        : 'No matches on Open Library.');
    } catch (err) {
      if (seq !== _olSeq) return;
      closeOlAC();
      olHint(err.message || 'Lookup failed.', true);
    }
  }, 350);   // Open Library throttles anonymous callers at ~1 req/sec
}

function renderOlAC() {
  const ac = document.getElementById('ol-ac');
  if (!ac) return;
  if (!_olResults.length) { closeOlAC(); return; }
  _olIndex = -1;
  ac.innerHTML = _olResults.map((r, i) => `
    <div class="ac-item tmdb-item" data-i="${i}" onmousedown="olPick(${i})">
      ${r.coverUrl
        ? `<img class="tmdb-thumb" src="${esc(r.coverUrl)}" alt="" loading="lazy">`
        : `<div class="tmdb-thumb tmdb-thumb-empty">📚</div>`}
      <div class="tmdb-meta">
        <div class="tmdb-title">${esc(r.stub ? `Kindle book ${r.asin}` : fullTitle(r))}${r.source === 'audible' ? ' <span class="src-badge">Audible</span>' : r.kindle ? ' <span class="src-badge">Kindle</span>' : ''}</div>
        <div class="tmdb-sub">${r.stub ? 'Not found in the catalogues checked — adds its ASIN and link; fill in the rest' : [r.author, r.series, r.year].filter(Boolean).map(esc).join(' · ')}</div>
        ${r.narrator ? `<div class="tmdb-sub">Read by ${esc(r.narrator)}</div>` : ''}
      </div>
    </div>`).join('');
  ac.style.display = 'block';
}

function olACKey(e) {
  const ac = document.getElementById('ol-ac');
  if (!ac || ac.style.display === 'none') return;
  const items = [...ac.querySelectorAll('.ac-item')];
  if (!items.length) return;

  if (e.key === 'ArrowDown') { e.preventDefault(); _olIndex = Math.min(_olIndex + 1, items.length - 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); _olIndex = Math.max(_olIndex - 1, 0); }
  else if (e.key === 'Enter' && _olIndex >= 0) { e.preventDefault(); olPick(_olIndex); return; }
  else if (e.key === 'Escape') { closeOlAC(); return; }
  else return;
  items.forEach((el, i) => el.classList.toggle('ac-active', i === _olIndex));
  if (items[_olIndex]) items[_olIndex].scrollIntoView({ block: 'nearest' });
}

// The ownership link a lookup knows: added unless the book already has a link
// from that service (a second Audible pill for the same book is noise).
function addOwnershipLink(url) {
  const name = linkServiceName(url);
  if (typeof linkPillMode === 'function' && linkPillMode('f')) {
    if (!(_linkPills.f || []).some(u => linkServiceName(u) === name)) addLinkPill('f', url);
    return;
  }
  const links = document.getElementById('f-links');
  if (links && !links.value.trim()) { links.value = url; previewLinks('f'); }
}

// The form's "First published" year from a lookup, unless the user typed
// their own: blank, or a value the last lookup put there, may be replaced;
// anything else is kept. -> whether it was filled.
function fillYearFromLookup(year) {
  const el = document.getElementById('f-year');
  const y = yearFromDate(year);
  if (!el || !y) return false;
  const cur = el.value.trim();
  if (cur && cur !== el.dataset.lookupFilled) return false;
  el.value = y;
  el.dataset.lookupFilled = y;
  return true;
}

// An Audible hit's date is the audiobook's release. The book may be older,
// so Open Library is asked for the work's first-published year — by the
// audiobook's ISBN when it has one, else by title and author — and the
// earlier of the two is kept. Failure keeps the release year.
async function audibleFirstPublished(r) {
  let y = r.isbn ? await olFirstPublishYear({ isbn: r.isbn }) : '';
  if (!y) y = await olFirstPublishYear({ title: r.title, author: r.author });
  return earliestYear(y, r.year);
}

function olPick(i) {
  const r = _olResults[i];
  if (!r) return;
  if (r.title) {
    document.getElementById('f-title').value = r.title;
    // The pick's own subtitle, or none: one left from an earlier pick would
    // belong to another book.
    document.getElementById('f-subtitle').value = r.subtitle || '';
  }
  if (r.author) document.getElementById('f-author').value = r.author;
  if (r.coverUrl) document.getElementById('f-coverUrl').value = r.coverUrl;
  if (r.series)   fillSeriesFromLookup(r.series);
  if (r.year)     fillYearFromLookup(r.year);
  if (r.kindle) {
    // A Kindle edition: its ASIN goes on an e-book copy (not the print copy a
    // bare ASIN would land on), with a link that opens it in Kindle.
    fillBookCopy({ format: 'ebook', asin: r.asin });
    addOwnershipLink(`https://read.amazon.com/?asin=${r.asin}`);
  } else if (r.source !== 'audible' && (r.isbn || r.asin)) fillBookCopy({ isbn: r.isbn, asin: r.asin });

  if (r.source === 'audible') {
    // An Audible result is an audiobook by definition: its ASIN, ISBN and
    // narrator land on an audiobook copy, in visible fields the user can undo
    // before saving. No Audible link: finding a book there is no sign of
    // owning it there.
    fillBookCopy({ format: 'audio', asin: r.asin, isbn: r.isbn, narrator: r.narrator });
  }

  closeOlAC();
  document.getElementById('f-ol').value = '';
  if (r.stub) {
    olHint(`Added the Kindle ASIN ${r.asin} and its link. Type the title and author.`);
    document.getElementById('f-title').focus();
    paintDup('books');
    return;
  }
  const filledFrom = `Filled from ${r.fromShare ? 'your Kindle share' : r.source === 'audible' ? 'Audible' : 'Open Library'}: ${r.title}${r.year ? ' (' + r.year + ')' : ''}`;
  olHint(filledFrom);
  paintDup('books');      // already in the library? (title/author/ISBN/ASIN all set now)

  const seq = ++_olGenreSeq;
  // Only if this is still the pick on screen: a second pick, or the form
  // closing, makes a late answer stale.
  const current = () => seq === _olGenreSeq && document.getElementById('modal').classList.contains('open');
  if (r.source === 'audible') audibleFirstPublished(r).then(y => { if (current()) fillYearFromLookup(y); });
  const say = added => { if (added.length) olHint(`${filledFrom} · genre: ${added.join(', ')}`); };
  if (Array.isArray(r.subjects)) say(addGenreValues('f-genre', genresFromSubjects(r.subjects)));
  else if (r.key) olWorkSubjects(r.key).then(subs => {
    if (!current()) return;
    say(addGenreValues('f-genre', genresFromSubjects(subs)));
  });
}

// A title search does not return subjects — asking for them would make every
// keystroke's results several times heavier — so they are fetched once, from
// the work record, after a result is actually picked. Failure is silent: no
// genres is the same outcome as before this existed.
let _olGenreSeq = 0;
async function olWorkSubjects(key) {
  if (!/^\/works\/OL\d+W$/.test(key)) return [];
  try {
    const res = await fetchWithTimeout(`https://openlibrary.org${key}.json`);
    if (!res.ok) return [];
    return subjectNames((await res.json()).subjects);
  } catch { return []; }
}



