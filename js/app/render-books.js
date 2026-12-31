// render-books.js — the Books tab: cover-image fetch, filters,
// debounced search, the genre filter row, the main render()
// and pagination. Split out of app.js; the series-sort
// helper and pagination were relocated here from later in the
// original file, since both are books-tab-only.

// ─── COVER IMAGE FETCH (books only) ───────────────────────────────────
async function fetchCover(book) {
  if (_coverCache[book.id] !== undefined) return _coverCache[book.id];
  _coverCache[book.id] = 'pending';
  try {
    const q = encodeURIComponent((book.title || '').slice(0, 60));
    const a = encodeURIComponent((book.author || '').slice(0, 40));
    const res = await fetch(
      `https://openlibrary.org/search.json?title=${q}&author=${a}&limit=1&fields=cover_i`
    );
    if (!res.ok) throw new Error('network');
    const data = await res.json();
    const coverId = data.docs?.[0]?.cover_i;
    if (coverId) {
      const url = `https://covers.openlibrary.org/b/id/${coverId}-M.jpg`;
      _coverCache[book.id] = url;
      const i = books.findIndex(b => b.id === book.id);
      if (i !== -1 && !books[i].coverUrl) {
        books[i].coverUrl = url;
        saveSoon();
      }
      return url;
    }
    _coverCache[book.id] = 'none';
    return 'none';
  } catch {
    _coverCache[book.id] = 'none';
    return 'none';
  }
}

let _coverObserver = null;
function getCoverObserver() {
  if (_coverObserver) return _coverObserver;
  _coverObserver = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      _coverObserver.unobserve(entry.target);
      const id = parseInt(entry.target.dataset.bookId, 10);
      const book = books.find(b => b.id === id);
      if (!book) return;
      const cls = entry.target.classList;
      // A Series view tile keeps its own size class (series-cover / series-sheet-cover).
      const keep = cls.contains('series-tile') ? [...cls].filter(c => c !== 'series-tile').join(' ') + ' series-cover-img' : null;
      const isList = cls.contains('book-row-initial');
      fetchCover(book).then(url => {
        if (!url || url === 'none' || url === 'pending') return;
        const img = document.createElement('img');
        img.className = keep || (isList ? 'book-row-thumb' : 'book-card-cover');
        img.src = url;
        img.alt = '';
        img.loading = 'lazy';
        if (entry.target.isConnected) entry.target.replaceWith(img);
      });
    });
  }, { rootMargin: '200px' });
  return _coverObserver;
}


// ─── FILTERS (books tab) ──────────────────────────────────────────────
// A pill cycles its value show → hide → off; "All" clears the row.
function setFilter(type, val) {
  if (val === 'all') clearFacet(filters[type]); else cycleFacet(filters[type], val);
  syncBookPills();
  currentPage = 1;
  render();
}


// ─── DEBOUNCED SEARCH ─────────────────────────────────────────────────
function debouncedRender() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    currentPage = 1;
    render();
  }, 200);
}


// ─── TAG INDEX ────────────────────────────────────────────────────────
function allBookGenres() { return distinctGenres(books); }

// The same multi-select menu the other two tabs use, in place of the single
// -select pill row this tab had — so several genres can be shown at once,
// and a long genre list no longer stretches across the screen.
function renderBookGenreFilter() {
  const host = document.getElementById('bookGenreFilter');
  if (host) host.innerHTML = genreFilterRow('books');
}


function setBookSort(val) {
  saveSortPref(viewMode === 'series' ? 'series' : 'books', val);
  render();
}

// ─── MAIN RENDER (books tab) ──────────────────────────────────────────
function render() {
  // First, so an early return below (an empty library, say) cannot skip it.
  const missingSlot = document.getElementById('booksMissing');
  if (missingSlot) missingSlot.innerHTML = listTools('books');
  paintNextReadsIfOpen();
  // The genre filter only depends on the books array, not on search/
  // filter/page state — skip the full-library pass unless it changed.
  if (_statsRenderedAt !== _booksMutation) {
    renderBookGenreFilter();
    _statsRenderedAt = _booksMutation;
  }

  syncSortOptions();
  paintFiltersButton('books');
  const summary = document.getElementById('booksSummary');
  if (summary && viewMode !== 'series') summary.hidden = true;
  const side = document.getElementById('seriesSide');
  if (side && viewMode !== 'series') side.hidden = true;
  document.getElementById('booksBody')?.classList.toggle('has-side', viewMode === 'series');
  const query = searchFold(document.getElementById('searchInput').value).trim();
  const sort  = document.getElementById('sortSelect').value;

  const key = `${query}|${sort}|${facetKey(filters.format)}|${facetKey(filters.status)}|${facetKey(filters.collection)}|${facetKey(filters.genres)}|${_booksMutation}|${sort === 'updated-desc' ? _stampsVersion : ''}`;
  if (_filteredCacheKey !== key || _filteredCache === null) {
    const fresh = books.filter(b => {
      if (!facetPasses(filters.format, v => formatsOf(b).includes(v))) return false;
      if (!facetPasses(filters.status, v => b.status === v)) return false;
      if (!facetPasses(filters.genres, v => hasGenre(b, v))) return false;
      if (query && !matchesAll(b._searchStr, query)) return false;
      if (!passesCollection(b)) return false;
      return true;
    });

    const updated = sort === 'updated-desc' ? byUpdated('books') : null;
    fresh.sort((a, b) => {
      switch (sort) {
        case 'updated-desc': return updated(a, b);
        case 'added-asc':  return a.id - b.id;
        case 'title-asc':  return titleSortKey(a.title).localeCompare(titleSortKey(b.title));
        case 'title-desc': return titleSortKey(b.title).localeCompare(titleSortKey(a.title));
        case 'author-asc': return authorSortKey(a.author).localeCompare(authorSortKey(b.author));
        case 'rating-desc': return (b.rating || 0) - (a.rating || 0);
        case 'copies-desc': return byCopies(a, b);
        // Most recent month first; books with no finished month after them,
        // newest added first among those.
        case 'finished-desc':
          return (b.finished || '').localeCompare(a.finished || '') || b.id - a.id;
        case 'series-asc': return seriesSort(a, b);
        default:           return b.id - a.id;
      }
    });

    _filteredCache = fresh;
    _filteredCacheKey = key;
  }
  const filtered = _filteredCache;

  const grid = document.getElementById('booksGrid');
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  if (currentPage > totalPages) currentPage = totalPages;

  if (!filtered.length) {
    grid.className = 'books-grid';
    grid.innerHTML = `<div class="empty-state">
      <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
        <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/>
        <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>
      </svg>
      <h3>${books.length === 0 ? 'Your library is empty' : 'No books match your filters'}</h3>
      <p style="font-size:14px">${books.length === 0 ? 'Add a book, import a JSON file, or set up Sync &amp; backup under ⋯ to pull your library from your data repo.' : 'Try adjusting your search or filters.'}</p>
    </div>`;
    document.getElementById('pagination').innerHTML = '';
    if (summary) summary.hidden = true;
    if (typeof closeSeriesSheet === 'function') closeSeriesSheet();   // its series has no books left
    return;
  }

  if (viewMode === 'series') { renderSeriesView(filtered, sort, grid); return; }

  const page = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  const fmtLabels = { physical: 'Physical', ebook: 'E-book', audio: 'Audiobook' };   // icons: custom-icons.js
  const fmtCls    = { physical: 'badge-physical', ebook: 'badge-ebook', audio: 'badge-audio' };
  // "Read · Jun 2025" when the month is known.
  const statusText = b => (b.status === 'read' && b.finished)
    ? `Read · ${finishedLabel(b.finished)}` : statusLabel('books', b.status);

  let html;
  if (viewMode === 'list') {
    html = page.map(b => {
      const firstLetter = esc((b.title || '?')[0].toUpperCase());
      const cachedCover = b.coverUrl || _coverCache[b.id];
      const hasValidCover = cachedCover && cachedCover !== 'none' && cachedCover !== 'pending';
      const thumbHtml = hasValidCover
        ? `<img class="book-row-thumb" src="${esc(cachedCover)}" alt="" loading="lazy">`
        : `<div class="book-row-initial" data-book-id="${b.id}">${firstLetter}</div>`;
      const fmtBadges = formatsOf(b).map(f =>
        `<span class="badge ${fmtCls[f] || ''}" title="${esc(f)}">${f in fmtLabels ? ico('books', f) : esc(f)}</span>`
      ).join('');
      return `<div class="book-row" data-detail="books:${b.id}">
        ${thumbHtml}
        <div class="book-row-content">
          <div class="book-row-title">${esc(b.title)}</div>
          <div class="book-row-meta">
            <div class="book-row-author">${esc(b.author || '')}${bookNarrator(b) ? ` <span class="book-row-narrator">· 🎙 ${esc(bookNarrator(b))}</span>` : ''}</div>
            <div class="book-row-badges">${fmtBadges}<span class="badge ${statusClass('books', b.status)}">${esc(statusText(b))}</span></div>
            <div class="book-row-actions">
              ${renderLinkButtons(b.links, true)}
              <button class="btn btn-sm" onclick="openEditModal(${b.id})" title="Edit">✏</button>
              <button class="btn btn-sm btn-danger" onclick="deleteBook(${b.id})" title="Delete">🗑</button>
            </div>
          </div>
        </div>
      </div>`;
    });
  } else {
    html = page.map(b => {
      const fmtBadges = formatsOf(b).map(f =>
        `<span class="badge ${fmtCls[f] || ''}">${f in fmtLabels ? `${ico('books', f)} ${fmtLabels[f]}` : esc(f)}</span>`).join('');
      const r = Math.max(0, Math.min(5, b.rating || 0));
      const stars = r > 0
        ? '★'.repeat(r) + `<span class="empty">${'★'.repeat(5 - r)}</span>`
        : '';

      const firstLetter = esc((b.title || '?')[0].toUpperCase());
      const cachedCover = b.coverUrl || _coverCache[b.id];
      const hasValidCover = cachedCover && cachedCover !== 'none' && cachedCover !== 'pending';
      const coverHtml = hasValidCover
        ? `<img class="book-card-cover" src="${esc(cachedCover)}" alt="" loading="lazy">`
        : `<div class="book-card-initial" data-book-id="${b.id}">${firstLetter}</div>`;

      return `<div class="book-card" data-detail="books:${b.id}" tabindex="0" role="button" aria-label="${esc(b.title)} — details">
        ${coverHtml}
        <div class="book-title">${esc(b.title)}</div>
        ${b.author ? `<div class="book-author">${esc(b.author)}</div>` : ''}
        ${b.series ? `<div class="book-series">📖 ${esc(seriesLine(b))}</div>` : ''}
        ${(b.stories || []).length ? `<div class="book-series">📚 ${esc(storiesLine(b))}</div>` : ''}
        <div class="book-meta">
          ${fmtBadges}
          <span class="badge ${statusClass('books', b.status)}">${esc(statusText(b))}</span>
          ${stars ? `<span class="stars">${stars}</span>` : ''}
        </div>
      </div>`;
    });
  }

  grid.className = viewMode === 'list' ? 'books-list' : 'books-grid';
  const frag = document.createDocumentFragment();
  const tmp  = document.createElement('div');
  tmp.innerHTML = html.join('');
  while (tmp.firstChild) frag.appendChild(tmp.firstChild);
  grid.innerHTML = '';
  grid.appendChild(frag);

  const obs = getCoverObserver();
  grid.querySelectorAll('[data-book-id]').forEach(el => obs.observe(el));

  renderPagination(filtered.length, totalPages);
}


// ─── SERIES SORT HELPER ────────────────────────────────────────────────
function seriesSort(a, b) {
  function parseSeries(book) {
    if (!book.series) return null;
    const { name, number } = splitSeries(book.series);
    return { name: seriesKey(name), index: number ? parseFloat(number) : 0 };
  }

  const sa = parseSeries(a);
  const sb = parseSeries(b);

  if (!sa && !sb) return 0;
  if (!sa) return 1;
  if (!sb) return -1;

  const nameCmp = sa.name.localeCompare(sb.name);
  if (nameCmp !== 0) return nameCmp;
  return sa.index - sb.index;
}


// ─── PAGINATION ───────────────────────────────────────────────────────
function renderPagination(total, totalPages) {
  const pg = document.getElementById('pagination');
  if (totalPages <= 1) { pg.innerHTML = ''; return; }

  const start = (currentPage - 1) * PAGE_SIZE + 1;
  const end   = Math.min(currentPage * PAGE_SIZE, total);

  let html = `<span class="page-info">${start}–${end} of ${total}</span>`;
  html += `<button class="btn btn-sm" onclick="goPage(${currentPage - 1})" ${currentPage === 1 ? 'disabled' : ''}>‹ Prev</button>`;

  const w = 2;
  for (let p = 1; p <= totalPages; p++) {
    if (p === 1 || p === totalPages || (p >= currentPage - w && p <= currentPage + w)) {
      html += `<button class="btn btn-sm ${p === currentPage ? 'btn-primary' : ''}" onclick="goPage(${p})">${p}</button>`;
    } else if (p === currentPage - w - 1 || p === currentPage + w + 1) {
      html += `<span class="page-info">…</span>`;
    }
  }

  html += `<button class="btn btn-sm" onclick="goPage(${currentPage + 1})" ${currentPage === totalPages ? 'disabled' : ''}>Next ›</button>`;
  pg.innerHTML = html;
}

function goPage(p) {
  currentPage = Math.max(1, p);
  render();
  document.getElementById('booksGrid').scrollIntoView({ behavior: 'smooth', block: 'start' });
}


