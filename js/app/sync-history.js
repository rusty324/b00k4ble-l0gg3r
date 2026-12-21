// sync-history.js — put an earlier version of a collection back, from the
// data repo's own git history. sync.js lists the versions and reads one
// (ghStore.history / readVersion); this file decides what restoring it means
// for the library and does it.
//
// By default a restore is additive, like every other write: each record that
// version held goes back to how it was then, and a record it held that is
// gone now (deleted, or lost) comes back. Records added since are kept —
// removing them would be a delete the user did not ask for.
//
// The user can ask for that delete (keepNew: false): then the collection
// ends up holding exactly what that version held, and the records added
// since are deleted the ordinary way — removed here, so save() leaves
// tombstones that carry the deletion to the repo and other devices.
//
// Nothing is lost by restoring either way: the version it replaces is itself
// a commit in the repo, and can be restored the same way.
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
      // Sync fields stay out of the app's arrays (applySyncedData does the
      // same): a version's old `_ts` kept here was saved with the record,
      // and then read as an edit of a field named `_ts`.
      const { restoredAt, _ts, ...rest } = r;
      return spec.normalize(JSON.parse(JSON.stringify(rest)));
    });
}

// What restoring `records` would do to the library, without doing it.
// -> { total, back: [id], revert: [id], same, keptNew, newer: [id] }
//   back:    in that version, not in the library now
//   revert:  in both, but different now — goes back to how it was then
//   same:    in both and unchanged
//   newer:   in the library now, not in that version — kept, unless the
//            restore is asked not to keep them; keptNew is their count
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
  const newer = [...now.keys()].filter(id => !ids.has(id));
  return { total: old.length, back, revert, same, keptNew: newer.length, newer };
}

// Restore `records` (a version read from the repo) into the library, then
// save, which uploads. keepNew: false also deletes the records added since.
// -> the preview counts of what was done, plus removed: [id] (the records
// added since that were deleted; empty when they were kept).
function restoreVersion(collection, records, { keepNew = true } = {}) {
  const spec = SYNC_COLLECTIONS[collection];
  if (!spec) throw new Error(`Unknown collection ${collection}`);
  const plan = previewRestore(collection, records);
  plan.removed = keepNew ? [] : plan.newer;
  if (!plan.back.length && !plan.revert.length && !plan.removed.length) return plan;
  const old = new Map(versionRecords(collection, records).map(r => [r.id, r]));
  const drop = new Set(plan.removed);
  let next = collectionArray(collection).slice();
  const at = new Map(next.map((r, i) => [r.id, i]));
  for (const id of plan.revert) next[at.get(id)] = old.get(id);
  if (drop.size) next = next.filter(r => !drop.has(r.id));
  for (const id of plan.back) next.push(old.get(id));
  assignCollection(collection, next);
  markRestored(collection, plan.back);
  UNDO_SAVE[collection]();
  if (typeof renderPage === 'function') renderPage();
  return plan;
}
