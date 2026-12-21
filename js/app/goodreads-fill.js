// goodreads-fill.js — "Got it" on a wishlist book that carries a Goodreads
// link fills the add form with the book's details and drops that link (a
// Goodreads page is where you read about a book, not where you own it).
//
// Goodreads itself cannot be asked: its API closed in 2020 and its pages
// send no CORS header, so a browser cannot read them. Open Library indexes
// Goodreads edition ids (search field id_goodreads), so the link's id finds
// the book there; failing that, the wishlist's own title and author do, with
// the title required to match. From the match:
//   title, subtitle, author, first-published year, cover (only if blank)
//   genres        the work's subjects, as any Open Library pick (genresFromSubjects)
//   series        lookupSeries on an ISBN of the matched edition (or the work's)
//   description   the work's, kept for the new book once it is saved
// The ISBN is used for those lookups only: it is not put on a copy, since it
// names whichever edition Goodreads listed, not one you own.
// No match leaves the form as the wishlist filled it, Goodreads link included.

const GOODREADS_BOOK = /^https?:\/\/(?:www\.|m\.)?goodreads\.com\/(?:[a-z]{2}\/)?book\/show\/(\d+)(?:[.-]([^/?#]*))?/i;

const goodreadsId = url => (String(url || '').match(GOODREADS_BOOK) || [])[1] || '';
const isGoodreadsBook = url => !!goodreadsId(url);

const GR_FIELDS = 'key,title,subtitle,author_name,first_publish_year,cover_i,isbn,subject,editions,editions.isbn,editions.key';

async function olSearchDocs(params) {
  const res = await fetchWithTimeout(`${OPENLIBRARY_SEARCH_URL}?${new URLSearchParams({ fields: GR_FIELDS, limit: '5', ...params })}`);
  if (!res.ok) return [];
  return (await res.json()).docs || [];
}

// -> an Open Library search doc for the Goodreads book, or null.
async function goodreadsMatch(url, title, author) {
  const id = goodreadsId(url);
  if (!id) return null;
  try {
    const byId = await olSearchDocs({ q: `id_goodreads:${id}`, limit: '1' });
    if (byId[0] && byId[0].title) return byId[0];
    if (!title) return null;
    const docs = await olSearchDocs({ title, ...(author ? { author } : {}) });
    const tk = dupTitleKey(title);
    return docs.find(d => d.title && dupTitleKey(d.title) === tk && namesAgree(author, (d.author_name || [])[0])) || null;
  } catch { return null; }
}

// The matched edition's ISBN (ISBN-13 first), else the work's first.
function goodreadsIsbn(doc) {
  const ed = ((doc.editions && doc.editions.docs) || [])[0];
  const pick = list => (list || []).find(i => /^97[89]\d{10}$/.test(i)) || (list || [])[0] || '';
  return cleanIsbn(pick(ed && ed.isbn) || pick(doc.isbn));
}

let _grSeq = 0;

// Called by gotWishlistItem once the book form is open and filled from the
// wishlist item. Asynchronous; a form closed or reused meanwhile is left alone.
async function fillFromGoodreads(links, title, author) {
  const url = (links || []).find(isGoodreadsBook);
  if (!url) return false;
  const seq = ++_grSeq;
  const move = _wishlistMove;
  const current = () => seq === _grSeq && _wishlistMove === move && document.getElementById('modal').classList.contains('open');
  olHint('Looking up the Goodreads book on Open Library…');

  const doc = await goodreadsMatch(url, title, author);
  if (!current()) return false;
  if (!doc) { olHint('Could not find that Goodreads book on Open Library; the link is kept.', true); return false; }

  const set = (fid, v) => { const el = document.getElementById(fid); if (el) el.value = v; };
  set('f-title', String(doc.title));
  set('f-subtitle', doc.subtitle ? String(doc.subtitle).trim() : '');
  if ((doc.author_name || [])[0]) set('f-author', doc.author_name[0]);
  const cover = document.getElementById('f-coverUrl');
  if (cover && !cover.value.trim() && doc.cover_i) cover.value = `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg`;
  if (doc.first_publish_year) fillYearFromLookup(String(doc.first_publish_year));

  // Every Goodreads link goes: what it was for is now on the form.
  setLinkPills('f', linkPillsForSave('f').filter(u => !isGoodreadsBook(u)));

  const subjects = subjectNames(doc.subject);
  const genres = addGenreValues('f-genre', genresFromSubjects(subjects));
  const isbn = goodreadsIsbn(doc);
  const [series, blurb] = await Promise.all([
    isbn ? lookupSeries(isbn, subjects).catch(() => ({ series: '' })) : Promise.resolve({ series: seriesString(seriesFromSubjects(subjects)) }),
    olWorkDescription(doc.key).catch(() => null),
  ]);
  if (!current()) return true;
  if (series.series) fillSeriesFromLookup(series.series);
  if (blurb) move.blurb = blurb;
  olHint(`Filled from Open Library (via Goodreads): ${doc.title}` +
    [series.series && `series ${series.series}`, genres.length && `genre ${genres.join(', ')}`, blurb && 'description']
      .filter(Boolean).map(s => ` · ${s}`).join(''));
  paintDup('books');
  return true;
}
