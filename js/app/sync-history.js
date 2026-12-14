// sync-history.js — put an earlier version of a collection back, from the
// data repo's own git history. sync.js lists the versions and reads one
// (ghStore.history / readVersion); this file decides what restoring it means
// for the library and does it.
//
// A restore is additive, like every other write: each record that version
// held goes back to how it was then, and a record it held that is gone now
// (deleted, or lost) comes back. Records added since are kept — removing
// them would be a delete the user did not ask for, and they stay one tap
// away from the Delete button. Nothing is lost by restoring: the version it
// replaces is itself a commit in the repo, and can be restored the same way.
//
// It goes through the same save as an edit. The changed records are this
// device's edits, so they win the merge with the repo (ghsync/store.js
// mergeRemote), and the ones brought back are marked restored, which is what
// lets them beat the tombstones their deletion left (state.js).

// The records of a version as this app holds them: no tombstones, no sync
// fields, normalized the way a load would.
function versionRecords(collection, records) {
  const spec = SYNC_COLLECTIONS[collection];
  if (!spec || !Array.isArray(records)) return [];
  return records
    .filter(r => r && typeof r === 'object' && !r.deleted && r.id != null)
    .map(r => {
      const { restoredAt, ...rest } = r;
      return spec.normalize(JSON.parse(JSON.stringify(rest)));
    });
}

// What restoring `records` would do to the library, without doing it.
// -> { total, back: [id], revert: [id], same, keptNew }
//   back:    in that version, not in the library now
//   revert:  in both, but different now — goes back to how it was then
//   same:    in both and unchanged
//   keptNew: in the library now, not in that version — stays as it is
function previewRestore(collection, records) {
  const old = versionRecords(collection, records);
  const now = new Map(collectionArray(collection).map(r => [r.id, _serOf(collection, r)]));
  const ids = new Set(old.map(r => r.id));
  const back = [], revert = [];
  let same = 0;
  for (const r of old) {
    if (!now.has(r.id)) back.push(r.id);
    else if (now.get(r.id) !== _serOf(collection, r)) revert.push(r.id);
    else same++;
  }
  let keptNew = 0;
  for (const id of now.keys()) if (!ids.has(id)) keptNew++;
  return { total: old.length, back, revert, same, keptNew };
}

// Restore `records` (a version read from the repo) into the library, then
// save, which uploads. -> the preview counts of what was done.
function restoreVersion(collection, records) {
  const spec = SYNC_COLLECTIONS[collection];
  if (!spec) throw new Error(`Unknown collection ${collection}`);
  const plan = previewRestore(collection, records);
  if (!plan.back.length && !plan.revert.length) return plan;
  const old = new Map(versionRecords(collection, records).map(r => [r.id, r]));
  const next = collectionArray(collection).slice();
  const at = new Map(next.map((r, i) => [r.id, i]));
  for (const id of plan.revert) next[at.get(id)] = old.get(id);
  for (const id of plan.back) next.push(old.get(id));
  assignCollection(collection, next);
  markRestored(collection, plan.back);
  UNDO_SAVE[collection]();
  if (typeof renderPage === 'function') renderPage();
  return plan;
}
