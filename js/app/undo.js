// undo.js — take back a delete or a merge (single or bulk, in any of the four
// libraries). Kept in memory for this page only: a reload starts clean.
//
// An entry holds copies of the records the action removed, and of any record
// it rewrote (a merge's survivor), taken just before the action. Undoing puts
// them back under their own ids — so "added" order and anything pointing at
// them still line up — and marks those ids restored, which is what lets them
// beat the tombstones the deletion left on this and other devices
// (state.js, ghsync/store.js).
//
// Only what the action touched is restored. Edits made since to other records
// stay as they are.

const _undo = [];            // newest last: { kind, label, removed: [record], revert: [record] }
const UNDO_DEPTH = 10;
const UNDO_SAVE = { books: () => save(), media: () => saveMedia(), wishlist: () => saveWishlist(), games: () => saveGames() };

const canUndo = () => _undo.length > 0;

// Call BEFORE the records are removed or rewritten.
//   removed: ids that the action deletes   revert: ids it rewrites in place
function rememberUndo(kind, label, removedIds, revertIds = []) {
  const arr = collectionArray(kind);
  const copy = r => JSON.parse(JSON.stringify(r, kind === 'books' ? stripSearchStr : undefined));
  const pick = ids => ids.map(id => arr.find(r => r.id === id)).filter(Boolean).map(copy);
  const removed = pick(removedIds), revert = pick(revertIds);
  if (!removed.length && !revert.length) return;
  _undo.push({ kind, label, removed, revert });
  if (_undo.length > UNDO_DEPTH) _undo.shift();
  paintUndoItem();
}

function paintUndoItem() {
  const btn = document.getElementById('settingsUndoBtn');
  if (!btn) return;
  const last = _undo[_undo.length - 1];
  btn.hidden = !last;
  if (last) btn.textContent = `↩ Undo: ${last.label}`;
}

function undoLast() {
  const u = _undo.pop();
  paintUndoItem();
  if (!u) return;
  const normalize = SYNC_COLLECTIONS[u.kind].normalize;
  const next = collectionArray(u.kind).slice();
  const at = id => next.findIndex(r => r.id === id);
  // A merge's survivor goes back to what it was.
  for (const rec of u.revert) {
    const i = at(rec.id);
    if (i >= 0) next[i] = normalize(rec); else next.push(normalize(rec));
  }
  // What was removed comes back, unless something is already there under the id.
  const back = [];
  for (const rec of u.removed) if (at(rec.id) < 0) { next.push(normalize(rec)); back.push(rec.id); }
  assignCollection(u.kind, next);
  markRestored(u.kind, back);
  UNDO_SAVE[u.kind]();
  if (typeof renderPage === 'function') renderPage();
  const n = u.removed.length;
  flashBanner(`Undone: ${u.label.charAt(0).toLowerCase()}${u.label.slice(1)}${n > 1 || (n && u.revert.length) ? ` (${n} restored)` : ''}.`, canUndo());
}
