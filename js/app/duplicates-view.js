// duplicates-view.js — ⋯ → "Find duplicates…": every group of records that
// the add form's duplicate check (sameRecord, core.js) would call the same
// thing, across Books, Movies & TV, Games and the Wishlist.
//
// The add form only stops a duplicate going in; this finds the ones already
// there — imported twice, added on two devices before they synced, or saved
// before the check existed. Each group lists its records oldest first, each
// with Open and Delete, and "Not duplicates" for a group that only looks
// alike (two different books called "Collected Stories"). That answer is
// kept on the records themselves (`notDuplicateOf`: the ids each was judged
// distinct from), so it syncs and exports like everything else.

const DUP_KINDS = [
  { kind: 'books',    title: '📚 Books',       save: () => save(),         del: id => deleteBook(id) },
  { kind: 'media',    title: '🎬 Movies & TV', save: () => saveMedia(),    del: id => deleteMediaItem(id) },
  { kind: 'games',    title: '🎮 Games',       save: () => saveGames(),    del: id => deleteGameItem(id) },
  { kind: 'wishlist', title: '📋 Wishlist',    save: () => saveWishlist(), del: id => deleteWishlistItem(id) },
];

const notDupOf = r => new Set(Array.isArray(r.notDuplicateOf) ? r.notDuplicateOf.map(Number) : []);

// The keys that can make two records the same, so only records sharing one
// are ever compared — a library of thousands is not compared pairwise.
function dupBuckets(kind, r) {
  const tk = dupTitleKey(r.title);
  switch (kind) {
    case 'books':    return [...[...bookIsbns(r)].map(x => `i:${x}`), ...[...bookAsins(r)].map(x => `a:${x}`), tk && `t:${tk}`];
    case 'media':    return [r.tmdbId != null && `m:${r.type}:${r.tmdbId}`, tk && `t:${r.type}:${tk}`];
    case 'games':    { const bk = dupTitleKey(splitEdition(r.title).base); return [bk && `t:${bk}`]; }
    case 'wishlist': return [tk && `t:${r.type}:${tk}`];
  }
  return [];
}

// The lowest similarity Find duplicates ever lists, and the default it shows.
const DUP_FLOOR = 60, DUP_DEFAULT_MIN = 80;
function dupMinScore() {
  try { const v = Number(localStorage.getItem('dupMinScore')); if (v >= DUP_FLOOR && v <= 100) return v; } catch {}
  return DUP_DEFAULT_MIN;
}

// The title a record is compared on (a game's without its edition).
const dupFuzzyKey = (kind, r) => dupTitleKey(kind === 'games' ? splitEdition(r.title).base : r.title);

// Pairs worth scoring: those sharing an exact key (dupBuckets), and those
// whose titles share enough three-letter runs to be a near-miss. A run that
// half the library has ("the", "ing") says nothing and is skipped, so a big
// library is never compared pairwise.
function dupCandidatePairs(kind, arr) {
  const pairs = new Set();
  const add = (i, j) => { if (i !== j) pairs.add(i < j ? `${i},${j}` : `${j},${i}`); };
  const buckets = new Map();
  arr.forEach((r, i) => dupBuckets(kind, r).filter(Boolean).forEach(k => {
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(i);
  }));
  for (const idx of buckets.values()) for (let x = 0; x < idx.length; x++) for (let y = x + 1; y < idx.length; y++) add(idx[x], idx[y]);
  const grams = arr.map(r => {
    const k = dupFuzzyKey(kind, r);
    const g = new Set();
    for (let i = 0; i + 3 <= k.length; i++) g.add(k.slice(i, i + 3));
    return g;
  });
  const index = new Map();
  grams.forEach((g, i) => g.forEach(t => { if (!index.has(t)) index.set(t, []); index.get(t).push(i); }));
  const cap = Math.max(50, arr.length / 2);
  grams.forEach((g, i) => {
    const shared = new Map();
    g.forEach(t => { const l = index.get(t); if (l.length <= cap) l.forEach(j => { if (j > i) shared.set(j, (shared.get(j) || 0) + 1); }); });
    for (const [j, n] of shared) if (n >= Math.max(1, Math.floor(Math.min(g.size, grams[j].size) * 0.4))) add(i, j);
  });
  return [...pairs].map(p => p.split(',').map(Number));
}

// Groups of records at least `min` alike, linked transitively: if A matches B
// by ISBN and B is a near-miss of C, all three are one group. A pair marked
// "Not duplicates" is never linked. Each group: { recs (oldest first),
// best: id → strongest link to another member {score, why}, weakest }.
function scoredDuplicateGroups(kind, min = 100) {
  const arr = collectionArray(kind);
  const parent = arr.map((_, i) => i);
  const find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const best = new Map();
  const edges = [];
  for (const [i, j] of dupCandidatePairs(kind, arr)) {
    const a = arr[i], b = arr[j];
    if (notDupOf(a).has(b.id) || notDupOf(b).has(a.id)) continue;
    const s = dupScore(kind, a, b);
    if (s.score < Math.max(min, DUP_FLOOR)) continue;
    edges.push(s.score);
    parent[find(i)] = find(j);
    for (const r of [a, b]) if (!best.has(r.id) || best.get(r.id).score < s.score) best.set(r.id, s);
  }
  const groups = new Map();
  arr.forEach((r, i) => {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(r);
  });
  return [...groups.values()].filter(g => g.length > 1)
    .map(g => {
      const recs = g.sort((a, b) => a.id - b.id);
      const gb = new Map(recs.map(r => [r.id, best.get(r.id)]));
      return { recs, best: gb, weakest: Math.min(...[...gb.values()].map(s => s.score)) };
    })
    .sort((a, b) => b.weakest - a.weakest || titleSortKey(a.recs[0].title).localeCompare(titleSortKey(b.recs[0].title)));
}

// Records sharing a group, as plain arrays (exact matches by default).
function duplicateGroups(kind, min = 100) {
  return scoredDuplicateGroups(kind, min).map(g => g.recs)
    .sort((a, b) => titleSortKey(a[0].title).localeCompare(titleSortKey(b[0].title)));
}

// One line saying what tells the copies apart.
function dupSummary(kind, r) {
  const added = idAsTime(r.id);
  const bits = {
    books:    () => [r.author, r.series, formatsOf(r).map(f => BOOK_FORMAT_LABEL[f] || f).join(', '), bookIsbns(r).size && `ISBN ${[...bookIsbns(r)][0]}`],
    media:    () => [r.year, (r.copies || []).length ? mediaCopiesSummary(r.copies) : ''],
    games:    () => [gamePlatformText(r)],
    wishlist: () => [r.creator, r.type],
  }[kind]();
  if (added !== null) bits.push(`added ${new Date(added).toLocaleDateString(undefined, { dateStyle: 'medium' })}`);
  return bits.filter(Boolean).map(String).join(' · ');
}

function dupRow(kind, r, s, g) {
  const why = s && s.why.length ? ` · ${s.why.join(', ')}` : '';
  return `<div class="dup-row">
      <input type="checkbox" class="dup-check" data-kind="${kind}" data-id="${r.id}" data-g="${g}"${_dupSel.has(`${kind}:${r.id}`) ? ' checked' : ''}
        aria-label="Select ${esc(r.title || 'Untitled')}" onclick="dupPick(event)">
      <div class="dup-row-text">
        <div class="missing-name">${esc(r.title || 'Untitled')}</div>
        ${s ? `<div class="dup-score" data-score="${s.score}"><span class="dup-pct ${s.score === 100 ? 'exact' : s.score >= 85 ? 'high' : 'low'}">${s.score}%</span>${esc(why)}</div>` : ''}
        <div class="missing-have">${esc(dupSummary(kind, r))}</div>
      </div>
      <div class="missing-actions">
        <button type="button" class="btn btn-sm" onclick="openDupItem('${kind}', ${r.id})">Open</button>
        <button type="button" class="btn btn-sm btn-danger" onclick="deleteDupItem('${kind}', ${r.id})">Delete</button>
      </div>
    </div>`;
}

// ─── Selecting several entries ────────────────────────────────────────
// Ticks live in the list; _dupSel ("kind:id") only carries them across a
// redraw (the similarity filter, cancelling a merge).
let _dupSel = new Set(), _dupAnchor = null;
const dupChecks = () => [...document.querySelectorAll('#dupesBody .dup-check')];

// Shift-click ticks (or unticks) everything listed between the last click
// and this one — across groups too.
function dupPick(e) {
  const cb = e.target, all = dupChecks();
  if (e.shiftKey && _dupAnchor && _dupAnchor !== cb && all.includes(_dupAnchor)) {
    const a = all.indexOf(_dupAnchor), b = all.indexOf(cb);
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) all[i].checked = cb.checked;
  }
  _dupAnchor = cb;
  paintDupSel();
}

// Tick everything between the first and last ticked entries in list order.
function dupSelectBetween() {
  const all = dupChecks(), on = all.map((c, i) => (c.checked ? i : -1)).filter(i => i >= 0);
  if (on.length < 2) return;
  for (let i = on[0]; i <= on[on.length - 1]; i++) all[i].checked = true;
  paintDupSel();
}

function dupSelectAll(on) { dupChecks().forEach(c => { c.checked = on; }); paintDupSel(); }

// The ticked entries as groups: [{ kind, g, ids }] in list order.
function dupSelection() {
  const out = new Map();
  for (const c of dupChecks().filter(c => c.checked)) {
    if (!out.has(c.dataset.g)) out.set(c.dataset.g, { kind: c.dataset.kind, g: c.dataset.g, ids: [] });
    out.get(c.dataset.g).ids.push(Number(c.dataset.id));
  }
  return [...out.values()];
}

function paintDupSel() {
  _dupSel = new Set(dupChecks().filter(c => c.checked).map(c => `${c.dataset.kind}:${c.dataset.id}`));
  const bar = document.getElementById('dupBar');
  if (!bar) return;
  const sel = dupSelection(), n = _dupSel.size;
  const mergeable = sel.filter(g => g.kind !== 'wishlist' && g.ids.length > 1);
  const pairs = sel.filter(g => g.ids.length > 1);
  const total = dupChecks().length;
  bar.innerHTML = `<span class="dup-bar-count" id="dupCount">${n} selected</span>
    <button type="button" class="btn btn-sm" id="dupAll" onclick="dupSelectAll(${n < total})">${n < total ? 'Select all' : 'Clear'}</button>
    ${n ? `<button type="button" class="btn btn-sm" onclick="dupSelectBetween()"${n < 2 ? ' disabled' : ''}>Select between</button>` : ''}
    <button type="button" class="btn btn-sm btn-primary" id="dupMergeSel" onclick="mergeSelectedDups()"${mergeable.length ? '' : ' disabled'}>Merge selected</button>
    <button type="button" class="btn btn-sm" id="dupNotSel" onclick="notDuplicatesSelected()"${pairs.length ? '' : ' disabled'}>Not duplicates</button>
    <button type="button" class="btn btn-sm btn-danger" id="dupDelSel" onclick="deleteSelectedDups()"${n ? '' : ' disabled'}>Delete selected</button>`;
}

// Entries ticked within the same group are merged into one title per group;
// one group opens the usual dialog, several are merged with its defaults.
function mergeSelectedDups() {
  const groups = dupSelection().filter(g => g.kind !== 'wishlist' && g.ids.length > 1);
  if (!groups.length) return;
  if (groups.length === 1) { _dupSel = new Set(); return openMergeDialog(groups[0].kind, groups[0].ids); }
  const count = groups.reduce((n, g) => n + g.ids.length, 0);
  if (!confirm(`Merge the ${count} ticked entries into ${groups.length} titles (one per group of duplicates)? Each keeps its best-filled entry.`)) return;
  const titles = groups.map(g => applyMerge(g.kind, mergeRecs(g.kind, g.ids)));
  _dupSel = new Set();
  renderPage();
  flashBanner(`Merged ${count} entries into ${titles.filter(Boolean).length} titles.`, true);
  openDuplicates();
}

function notDuplicatesSelected() {
  const groups = dupSelection().filter(g => g.ids.length > 1);
  if (!groups.length) return;
  _dupSel = new Set();
  groups.forEach(g => markNotDuplicates(g.kind, g.ids, true));
  groups.map(g => g.kind).filter((k, i, a) => a.indexOf(k) === i).forEach(k => DUP_KINDS.find(d => d.kind === k).save());
  openDuplicates();
}

function deleteSelectedDups() {
  const groups = dupSelection();
  const count = groups.reduce((n, g) => n + g.ids.length, 0);
  if (!count || !confirm(`Delete the ${count} ticked entr${count === 1 ? 'y' : 'ies'}?`)) return;
  for (const { kind, ids } of groups) {
    const drop = new Set(ids);
    rememberUndo(kind, `Deleted ${ids.length} duplicate${ids.length === 1 ? '' : 's'}`, ids);
    const keep = list => list.filter(r => !drop.has(r.id));
    if (kind === 'books') books = keep(books);
    else if (kind === 'media') mediaLibrary = keep(mediaLibrary);
    else if (kind === 'games') videoGames = keep(videoGames);
    else bookWishlist = keep(bookWishlist);
    DUP_KINDS.find(d => d.kind === kind).save();
  }
  _dupSel = new Set();
  renderPage();
  flashBanner(`Deleted ${count} entr${count === 1 ? 'y' : 'ies'}.`, true);
  openDuplicates();
}

function setDupMinScore(v) {
  try { localStorage.setItem('dupMinScore', String(v)); } catch {}
  openDuplicates();
}

function openDuplicates() {
  const min = dupMinScore();
  const sections = DUP_KINDS.map(d => ({ ...d, groups: scoredDuplicateGroups(d.kind, min) })).filter(d => d.groups.length);
  const total = sections.reduce((n, d) => n + d.groups.length, 0);
  document.getElementById('dupesBody').innerHTML = `
    <div class="modal-title" id="dupesTitle">Possible duplicates</div>
    <label class="dupes-filter">Show matches at least
      <select id="dupMinScore" onchange="setDupMinScore(this.value)">
        ${[100, 95, 90, 80, 70, 60].map(v => `<option value="${v}"${v === min ? ' selected' : ''}>${v === 100 ? '100% (exact only)' : `${v}% similar`}</option>`).join('')}
      </select></label>
    ${total ? `<p class="dupes-intro">${total} group${total === 1 ? '' : 's'} of entries that look like the same thing.
      Keep one and delete the rest, or say they are different.
      Each entry shows how alike it is to the closest other one in its group.
      Tick entries to act on several at once; Shift-click a second tick, or use Select between, to take everything listed between two ticked entries.</p>
      <div class="dup-bar" id="dupBar"></div>` : ''}
    ${total ? sections.map(d => `
      <h3 class="dupes-kind">${d.title}</h3>
      <div class="missing-list">${d.groups.map((g, gi) => `
        <div class="missing-item dup-group">
          ${g.recs.map(r => dupRow(d.kind, r, g.best.get(r.id), `${d.kind}${gi}`)).join('')}
          <div class="missing-actions">
            ${d.kind !== 'wishlist' ? `<button type="button" class="btn btn-sm btn-primary" onclick="openMergeDialog('${d.kind}', ${jsArg(g.recs.map(r => r.id))})">Merge into one title</button>` : ''}
            <button type="button" class="btn btn-sm" onclick="markNotDuplicates('${d.kind}', ${jsArg(g.recs.map(r => r.id))})">Not duplicates</button>
          </div>
        </div>`).join('')}</div>`).join('')
      : `<p class="muted">No duplicates found${min > DUP_FLOOR ? ' at this setting — try a lower one' : ''}.</p>`}
    <div class="detail-actions"><span class="detail-spacer"></span>
      <button type="button" class="btn" onclick="closeDuplicates()">Close</button></div>`;
  document.getElementById('dupesModal').classList.add('open');
  paintDupSel();
}

function closeDuplicates() { document.getElementById('dupesModal')?.classList.remove('open'); }

function handleDupesBackdrop(e) {
  if (e.target === document.getElementById('dupesModal')) closeDuplicates();
}

// The wishlist has no detail sheet; its edit form shows everything.
function openDupItem(kind, id) {
  closeDuplicates();
  if (kind === 'wishlist') openWishlistModal(id);
  else openDetail(kind, id);
}

// The tab's own delete (with its confirm), then the sheet again, minus it.
function deleteDupItem(kind, id) {
  DUP_KINDS.find(d => d.kind === kind).del(id);
  if (!collectionArray(kind).some(r => r.id === id)) { renderPage(); openDuplicates(); }
}

// ─── Merge ────────────────────────────────────────────────────────────
// Books, Movies & TV and Games: one title holding every copy (a book's
// copies keep their own ISBN, ASIN and narrator). The dialog names the
// survivor, says where the entries disagreed and what wins, and offers to
// treat set-like edition text ("… Collection") as a set.
let _merge = null;   // { kind, ids }

function mergeRecs(kind, ids) {
  return ids.map(id => collectionArray(kind).find(r => r.id === id)).filter(Boolean);
}

// opts.done(merged | null): where to go afterwards (default: back to the
// duplicates list). The selection bar's Merge passes its own.
function openMergeDialog(kind, ids, opts = {}) {
  const recs = mergeRecs(kind, ids);
  if (recs.length < 2) return;
  _merge = { kind, ids, done: opts.done || (() => openDuplicates()) };
  document.getElementById('dupesModal').classList.add('open');
  const survivor = mergeSurvivor(recs);
  const preview = mergeRecords(kind, survivor, recs.filter(r => r !== survivor));
  const differs = (label, vals, shown, won) => new Set(vals.map(String)).size > 1
    ? `<li><strong>${label}:</strong> ${vals.map(v => esc(shown(v))).join(' vs ')} → <strong>${esc(shown(won))}</strong></li>` : '';
  const disagreements = [
    differs('Status', recs.map(r => r.status), v => statusLabel(kind, v), preview.status),
    differs('Rating', recs.map(r => r.rating || 0), v => (v ? `${v}★` : 'unrated'), preview.rating || 0),
    differs('Year', recs.map(r => r.year || ''), v => v || 'none', preview.year || ''),
  ].join('');
  // Where the wording differs, the user picks; the survivor's is preselected.
  const choice = (field, label, vals) => {
    const distinct = [...new Set(vals.map(v => String(v || '').trim()).filter(Boolean))];
    if (distinct.length < 2) return '';
    const cur = String(survivor[field] || '').trim();
    return `<fieldset class="merge-choice"><legend>${label}</legend>${distinct.map(v => `<label>
      <input type="radio" name="merge-${field}" value="${esc(v)}"${v === cur ? ' checked' : ''}${field === 'title' ? ' onchange="document.getElementById(\'mergeKeepTitle\').textContent = this.value"' : ''}> ${esc(v)}</label>`).join('')}</fieldset>`;
  };
  const choices = choice('title', 'Keep which title?', recs.map(r => r.title)) +
    (kind === 'books' ? choice('author', 'Keep which author?', recs.map(r => r.author)) : '');
  const setLike = kind === 'books' ? [] : setLikeEditions(recs);
  const copies = preview.copies || [];
  document.getElementById('dupesBody').innerHTML = `
    <div class="modal-title" id="dupesTitle">Merge into one title</div>
    <p>Keeps <strong id="mergeKeepTitle">${esc(survivor.title)}</strong>${survivor.year ? ` (${esc(String(survivor.year))})` : ''} with
      ${copies.length} cop${copies.length === 1 ? 'y' : 'ies'}; the other ${recs.length - 1 === 1 ? 'entry is' : `${recs.length - 1} entries are`} removed.</p>
    ${disagreements ? `<p class="hint">Where they disagreed:</p><ul class="merge-diffs">${disagreements}</ul>` : ''}
    ${choices}
    ${setLike.map(e => `<label class="merge-set"><input type="checkbox" checked data-set-edition="${esc(e)}">
      Treat “${esc(e)}” as a set, not an edition</label>`).join('')}
    <div class="detail-actions"><span class="detail-spacer"></span>
      <button type="button" class="btn" onclick="cancelMerge()">Cancel</button>
      <button type="button" class="btn btn-primary" onclick="confirmMerge()">Merge</button></div>`;
}

function cancelMerge() {
  const done = _merge?.done || (() => openDuplicates());
  _merge = null;
  done(null);
}

// Folds recs into their survivor and saves; the caller redraws.
function applyMerge(kind, recs, opts = {}) {
  if (recs.length < 2) return null;
  const survivor = mergeSurvivor(recs);
  const merged = mergeRecords(kind, survivor, recs.filter(r => r !== survivor), opts);
  const drop = new Set(recs.filter(r => r !== survivor).map(r => r.id));
  rememberUndo(kind, `Merged ${recs.length} into “${merged.title}”`, [...drop], [survivor.id]);
  const keep = list => list.filter(r => !drop.has(r.id)).map(r => (r.id === merged.id ? merged : r));
  if (kind === 'books') { books = keep(books); save(); }
  else if (kind === 'media') { mediaLibrary = keep(mediaLibrary); saveMedia(); }
  else { videoGames = keep(videoGames); saveGames(); }
  return merged;
}

function confirmMerge() {
  if (!_merge) return;
  const { kind, ids, done } = _merge;
  _merge = null;
  const recs = mergeRecs(kind, ids);
  if (recs.length < 2) return done(null);
  const asSets = [...document.querySelectorAll('#dupesBody [data-set-edition]')].filter(b => b.checked).map(b => b.dataset.setEdition);
  const picked = f => document.querySelector(`#dupesBody input[name="merge-${f}"]:checked`)?.value;
  const merged = applyMerge(kind, recs, { asSets, title: picked('title'), author: picked('author') });
  _dupSel = new Set();
  renderPage();
  flashBanner(`Merged ${recs.length} into “${merged.title}”.`, true);
  done(merged);
}

// Kept for the media suite and any caller from before the dialog.
function mergeDuplicates(ids, kind = 'media') { openMergeDialog(kind, ids); }

// Every record in the group is marked distinct from every other, so the
// group never comes back; a new copy added later still matches as usual.
function markNotDuplicates(kind, ids, batch = false) {
  const group = new Set(ids);
  const arr = collectionArray(kind);
  for (let i = 0; i < arr.length; i++) {
    if (!group.has(arr[i].id)) continue;
    const others = new Set([...notDupOf(arr[i]), ...ids.filter(id => id !== arr[i].id)]);
    arr[i] = { ...arr[i], notDuplicateOf: [...others].sort((a, b) => a - b) };
  }
  if (batch) return;
  DUP_KINDS.find(d => d.kind === kind).save();
  openDuplicates();
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.getElementById('dupesModal')?.classList.contains('open')) closeDuplicates();
});
