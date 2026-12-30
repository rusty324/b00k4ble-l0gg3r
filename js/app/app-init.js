// app-init.js — import/export, the scroll-to-top button, and the
// startup sequence. Must load LAST: init calls switchTab(), which
// calls into every tab's render() — all of which must already be
// defined. Split out of app.js.

// ─── IMPORT / EXPORT ─────────────────────────────────────────────────
// An export is { lastUpdatedOn, items } rather than the bare array it used to
// be: an array has nowhere to carry a field. importData() reads both, so every
// export made before this still loads, and so does the data repo's own
// array-shaped files should one ever be fed in by hand.
function exportData() {
  let data, filename;
  if (activeTab === 'media') {
    data = mediaLibrary; filename = 'my-media-library.json';
  } else if (activeTab === 'wishlist') {
    data = bookWishlist; filename = 'my-wishlist.json';
  } else if (activeTab === 'games') {
    data = videoGames; filename = 'my-games-library.json';
  } else {
    data = books; filename = 'my-library.json';
  }
  const updated = tabUpdatedAt(activeTab);
  const payload = {
    lastUpdatedOn: updated === null ? null : new Date(updated).toISOString(),
    items: data,
  };
  const blob = new Blob([JSON.stringify(payload, stripSearchStr, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
}

// An imported record whose id this device has deleted gets a fresh id.
// Importing is an explicit "I want this back"; under its old id the deletion
// would win the next sync merge and remove it again.
function reviveIfDeleted(collection, record) {
  return tombsFor(collection)[record.id] ? { ...record, id: newId() } : record;
}

// Imports JSON text into the active tab's list, wherever the text came from.
// True once imported, false if the confirm was declined; throws on text that
// is not an export.
function importJsonText(text) {
  const parsed = JSON.parse(text);
  // New exports wrap the records; older ones are the bare array.
  const data = Array.isArray(parsed) ? parsed
             : (parsed && Array.isArray(parsed.items)) ? parsed.items
             : null;
  if (!data) throw new Error('Expected a JSON array, or an export with an "items" array');

  if (activeTab === 'media') {
    if (!confirm(`Import ${plural(data.length, 'media item')}? Duplicates (by ID) will be skipped.`)) return false;
    const existingIds = new Set(mediaLibrary.map(m => m.id));
    const newItems = data
      .map(normalizeMediaItem)
      .map(r => reviveIfDeleted('media', r))
      .filter(m => !existingIds.has(m.id));
    mediaLibrary = [...mediaLibrary, ...newItems];
    saveMedia();
    renderPage();
    alert(`Imported ${plural(newItems.length, 'new title', 'new titles')} (${plural(data.length - newItems.length, 'duplicate')} skipped).`);
  } else if (activeTab === 'wishlist') {
    if (!confirm(`Import ${plural(data.length, 'wishlist item')}? Duplicates (by ID) will be skipped.`)) return false;
    const existingIds = new Set(bookWishlist.map(w => w.id));
    const newItems = data
      .map(normalizeWishlistItem)
      .map(r => reviveIfDeleted('wishlist', r))
      .filter(w => !existingIds.has(w.id));
    bookWishlist = [...bookWishlist, ...newItems];
    saveWishlist();
    renderPage();
    alert(`Imported ${plural(newItems.length, 'new item', 'new items')} (${plural(data.length - newItems.length, 'duplicate')} skipped).`);
  } else if (activeTab === 'games') {
    if (!confirm(`Import ${plural(data.length, 'game')}? Duplicates (by ID) will be skipped.`)) return false;
    const existingIds = new Set(videoGames.map(g => g.id));
    const newItems = data
      .map(normalizeVideoGame)
      .map(r => reviveIfDeleted('games', r))
      .filter(g => !existingIds.has(g.id));
    videoGames = [...videoGames, ...newItems];
    saveGames();
    renderPage();
    alert(`Imported ${plural(newItems.length, 'new game', 'new games')} (${plural(data.length - newItems.length, 'duplicate')} skipped).`);
  } else {
    if (!confirm(`Import ${plural(data.length, 'book')}? Duplicates (by ID) will be skipped.`)) return false;
    const existingIds = new Set(books.map(b => b.id));
    const newBooks = data
      .map(normalizeBook)
      .map(r => reviveIfDeleted('books', r))
      .filter(b => !existingIds.has(b.id));
    books = [...books, ...newBooks];
    save();
    renderPage();
    alert(`Imported ${plural(newBooks.length, 'new book', 'new books')} (${plural(data.length - newBooks.length, 'duplicate')} skipped).`);
  }
  return true;
}

// A file was chosen, from the dialog's button.
function importData(e) {
  const file = e.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = ev => {
    try {
      if (importJsonText(ev.target.result)) closeImportModal();
    } catch (err) {
      alert('Failed to import: ' + err.message);
    }
  };

  reader.readAsText(file);
  e.target.value = '';
}

// The import dialog: choose a file, or paste the JSON itself. It takes its
// title from the menu item, which names the list being imported into.
function openImportModal() {
  document.getElementById('importTitle').textContent =
    document.getElementById('settingsImportBtn').textContent.replace('⬆', '').trim();
  document.getElementById('importText').value = '';
  importTextStatus('');
  document.getElementById('importModal').classList.add('open');
  document.getElementById('importFileBtn').focus();
}

function closeImportModal() {
  document.getElementById('importModal').classList.remove('open');
}

function handleImportBackdrop(e) {
  if (e.target === document.getElementById('importModal')) closeImportModal();
}

function importTextStatus(msg) {
  document.getElementById('importTextStatus').textContent = msg;
}

// A problem is reported beside the text, which stays put to be corrected.
function importPastedText() {
  const text = document.getElementById('importText').value.trim();
  importTextStatus('');
  if (!text) { importTextStatus('Paste the JSON text first, or choose a file.'); return; }
  try {
    if (importJsonText(text)) closeImportModal();
  } catch (err) {
    importTextStatus('Failed to import: ' + err.message);
  }
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.getElementById('importModal')?.classList.contains('open')) closeImportModal();
});


// ─── SCROLL TO TOP BUTTON ─────────────────────────────────────────────
window.addEventListener('scroll', () => {
  const btn = document.getElementById('scrollTopBtn');
  if (btn) btn.classList.toggle('visible', window.scrollY > 300);
}, { passive: true });


// ─── INIT ─────────────────────────────────────────────────────────────
// The look (theme) is applied by js/app/look.js as it loads.
switchTab(activeTab);
