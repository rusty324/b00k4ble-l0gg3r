// Wires this app to ghsync — see ghsync/CLAUDE.md for the package itself.
//
// Loaded as a module, so it runs after app.js (a classic script) has already
// parsed, initialised from localStorage and rendered. That ordering is the
// whole design: the app works standalone and stays authoritative locally,
// and this file adds a transport on top rather than replacing its storage.
//
// Data flows in exactly two directions, and never in a loop:
//   app writes  -> save() -> syncPush() -> window.ghPush -> store.save()
//   repo/tab    -> store 'changed' -> applySyncedData() -> renderPage()

import { createStore } from './ghsync/store.js';
import { syncSections, setupRows, badgeState, h } from './ghsync/settings-ui.js';
import { encryptJson, decryptJson, isEnvelope } from './ghsync/crypto.js';

const COLLECTIONS = ['books', 'media', 'wishlist', 'games'];
const FILE_NAMES = {
  books: 'books.json', media: 'media.json',
  wishlist: 'wishlist.json', games: 'games.json',
};

// ─── which folder in the data repo ────────────────────────────────────
// The file names are fixed; the folder holding them is not, so a data repo
// can keep this app's four files somewhere other than `data/` — beside
// another app's, or at the repo root.
const FOLDER_KEY = 'booklogger.datafolder';

// '' means the repo root. Anything with a traversal segment, a backslash or
// a character GitHub would have to escape is rejected outright rather than
// quietly rewritten, so a typo cannot silently point at a different path.
function cleanFolder(raw) {
  const f = String(raw ?? '').trim().replace(/^\/+|\/+$/g, '');
  if (!f) return '';
  if (!/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(f)) return null;
  if (f.split('/').some(seg => seg === '.' || seg === '..')) return null;
  return f;
}

function storedFolder() {
  // `data` is the default every existing install is already using, so an
  // absent setting has to keep meaning exactly that.
  const stored = localStorage.getItem(FOLDER_KEY);
  const clean = stored == null ? 'data' : cleanFolder(stored);
  return clean == null ? 'data' : clean;
}

const pathFor = (folder, collection) =>
  (folder ? `${folder}/` : '') + FILE_NAMES[collection];

const filesFor = folder => Object.fromEntries(
  COLLECTIONS.map(c => [c, pathFor(folder, c)]));

// The folder the store's paths currently point at.
let currentFolder = storedFolder();

// Which collection a repo path holds, whatever folder it is in.
const collectionOf = path => COLLECTIONS.find(c => path === FILE_NAMES[c] || path.endsWith(`/${FILE_NAMES[c]}`)) || null;

let applying = false;   // suppresses the echo of our own write

// The four collections are already stored by the app (myLibrary,
// mediaLibrary, …). ghsync used to keep a second full copy of each, so the
// library counted twice against the ~5 MB localStorage quota. It now reads
// them from the app and writes them back through it; its own key holds only
// a marker and a list of per-record hashes (ghsync/cache.js, `source`).
function cacheSource(path) {
  const collection = collectionOf(path);
  if (!collection) return null;
  return {
    get: () => window.syncSnapshot?.(collection) ?? null,
    set: (records) => {
      if (applying || !Array.isArray(records)) return;   // the app's own write, already in place
      if (window.applySyncedData?.(collection, records)) queueMicrotask(() => window.renderPage?.());
    },
  };
}

const isExport = d => !!d && typeof d === 'object' && !Array.isArray(d) && Array.isArray(d.items)
  && Object.keys(d).every(k => k === 'items' || k === 'lastUpdatedOn');

export const store = createStore({
  appId: 'booklogger',
  files: filesFor(storedFolder()),
  // Encrypted only once the user sets a password; the data repo being
  // private is the first line of defence, this is the second.
  encrypted: COLLECTIONS,
  // The first sync with a repo that already has a library asks rather than
  // merging with this device winning (js/app/sync-resolver.js).
  holdFirstMerge: (collection, local, remote) => !!window.syncNeedsDecision?.(collection, local, remote),
  cacheSource,
  // A file saved with Export is { lastUpdatedOn, items } (js/app/app-init.js),
  // and one put in the data repo by hand used to stop every device: a new
  // one read nothing and the rest refused to write over it. Its records are
  // read as the list they are; the next upload writes the file back as one.
  // Only that shape: any other object may be another tool's file.
  unwrap: data => isExport(data) ? data.items : data,
});

// Shrink copies an older version left behind (the whole library, per file)
// to the marker, keeping what they recorded as the last synced state.
for (const collection of COLLECTIONS) store.cache.compact(store.files[collection]);

// Retarget the store at a different folder, carrying the cached records
// across with it.
//
// This has to move the cache, not just the paths. ghsync keys its cache by
// repo path, so pointing `files` at an empty folder would leave store.get()
// returning [] for every collection — and applySyncedData would then write
// those empty arrays straight over the library. The records move; the shas
// do not, because a sha identifies a blob in the *old* file, so the new ones
// are cleared and the paths marked dirty to be created on the next push.
//
// `store.files` is the very object handed to createStore(), and every read
// inside the package goes through it, so mutating it in place retargets
// reads, writes, refresh and encryption together with no package change.
// -> { moved, from, to } or null when nothing changed.
function retargetFolder(folder) {
  const from = currentFolder;
  if (folder === from) return null;

  const moved = [];
  for (const collection of COLLECTIONS) {
    const oldPath = pathFor(from, collection);
    const newPath = pathFor(folder, collection);
    const records = store.cache.getData(oldPath);

    if (records != null) {
      store.cache.setData(newPath, records);
      localStorage.removeItem(store.cache.dataPrefix + oldPath);
      localStorage.removeItem(store.cache.dataPrefix.replace(/data\.$/, 'shadow.') + oldPath);
      moved.push(collection);
    }
    store.cache.setSha(oldPath, null);
    store.cache.setSha(newPath, null);
    store.cache.clearDirty(oldPath);
    if (records != null) store.cache.markDirty(newPath);

    store.files[collection] = newPath;
  }

  currentFolder = folder;
  localStorage.setItem(FOLDER_KEY, folder);
  return { moved, from, to: folder };
}

// ─── seeding ──────────────────────────────────────────────────────────
// ghsync keeps its own namespaced cache, separate from the keys app.js has
// been writing since long before sync existed. On a browser that already
// holds a library, that cache starts empty — and "Upload all local data"
// pushes the *cache*, so without this it would seed the repo with four
// empty arrays and a later refresh would then wipe the app. Seed only when
// a path has nothing: after that the two stay in step through ghPush.
function seedFromApp() {
  for (const collection of COLLECTIONS) {
    const path = store.files[collection];
    if (store.cache.getData(path) != null) continue;
    const records = window.syncSnapshot?.(collection);
    if (Array.isArray(records) && records.length) {
      store.cache.setData(path, records);
      // Marked unsent, so the first refresh does not overwrite it with the
      // repo's copy (refresh() skips dirty paths) — that overwrite silently
      // replaced a library that existed here before sync was connected (#34).
      // Instead the startup flush pushes it: GitHub answers with a conflict,
      // mergeRemote() combines both sides by id, and the union is what lands.
      store.cache.markDirty(path);
    }
  }
}

// ─── app -> repo ──────────────────────────────────────────────────────

window.ghPush = (collection, records) => {
  if (applying || !Array.isArray(records)) return;
  // store.save() emits 'changed' SYNCHRONOUSLY, before it awaits the network,
  // so without this guard the app's own write echoes straight back through
  // applyToApp() — re-normalizing every collection and re-rendering on every
  // keystroke-sized edit. The guard is dropped again as soon as save() reaches
  // its first await, so a later 'changed' from a real remote merge still lands.
  applying = true;
  try {
    // store.save() swallows push failures into sync status, so a rejection
    // here would be a bug rather than an offline device — but an unhandled
    // rejection in a save path is not worth risking.
    store.save(collection, records).catch(() => {});
  } finally {
    applying = false;
  }
};

// ─── repo -> app ──────────────────────────────────────────────────────
// `only` names the collection that changed. Anything else — notably the
// cross-tab 'external' event, which cannot say what moved — re-applies all
// four, which is correct but far more expensive, so it is not the default
// for the single-collection case.
function applyToApp(only) {
  if (!window.applySyncedData) return;
  applying = true;
  try {
    let changed = false;
    const list = COLLECTIONS.includes(only) ? [only] : COLLECTIONS;
    for (const collection of list) {
      // Nothing cached is "unknown", not "empty": store.get() answers [] for
      // both, and applying that would wipe the collection. It happens after a
      // disconnect, or in another tab when this one moves the data folder —
      // the cache keys it removes reach that tab as storage events.
      if (store.cache.getData(store.files[collection]) == null) continue;
      if (window.applySyncedData(collection, store.get(collection))) changed = true;
    }
    if (changed) window.renderPage?.();
  } finally {
    applying = false;
  }
}

store.onChange((e) => {
  if (e.type === 'sync-status') { paintBadge(); return; }
  if (e.type === 'needs-resolution') { window.queueSyncResolver?.(); return; }
  if (applying) return;          // our own save() echoing back
  applyToApp(e.collection);
});

// ─── settings panel ───────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);

// The app has no toast; its status banner is the closest thing and already
// carries the sync messages from the old public-repo fetch.
function toast(message, type = '') {
  const banner = $('statusBanner');
  if (!banner) return;
  banner.textContent = message;
  banner.classList.toggle('banner-error', type === 'error');
  banner.classList.add('visible');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => banner.classList.remove('visible'), 4000);
}

function paintBadge() {
  paintProblem();
  const el = $('syncBadge');
  if (!el) return;
  const { text, cls } = badgeState(store);
  el.className = `gh-badge ${cls}`;
  el.textContent = text;
  // Hover/long-press shows why, for anyone who does not open the panel.
  const { error } = store.syncStatus();
  el.title = error && (cls === 'pending' || cls === 'error') ? explainSyncError(error).short : '';
}

// ─── why isn't it syncing? ───────────────────────────────────────────
// "pending sync" on its own says only that something is waiting. The store
// always knows what went wrong; this turns it into something to act on.
// Matched by class name rather than instanceof for the package's errors that
// are not re-exported here, and by message for the browser's own.
function explainSyncError(err) {
  const t = store.client.target();
  const repo = t ? `${t.owner}/${t.repo}` : 'the data repo';
  const branch = t ? t.branch : 'main';
  const msg = String(err && err.message || err || '');

  if (err && err.name === 'ResolutionNeededError') return {
    short: 'This device and the data repo hold different libraries — choose how to combine them.',
    why: `This is the first sync with ${repo}, and it already holds a library that differs from this device's. `
       + 'Nothing has been uploaded, so neither side has been changed.',
    fix: 'Choose whether to merge them or keep one side.',
  };
  if (err && err.name === 'NotFoundError') return {
    short: `GitHub can't find ${repo} on “${branch}”, or the token can't see it.`,
    why: `GitHub can't find ${repo} on branch “${branch}” — or your token has no access to it. `
       + `For a private repo GitHub answers “not found” rather than “forbidden”, so a wrong name, `
       + `a wrong branch and a token that was not granted this repo all look the same.`,
    fix: `Check the owner, repo and branch above, and that the token has Contents: read & write on ${repo}.`,
  };
  if (err && err.name === 'AuthError') return {
    short: msg,
    why: /\.$/.test(msg) ? msg : `${msg}.`,
    fix: /rate limit/i.test(msg)
      ? 'This is GitHub throttling requests, not a bad token — it clears on its own; Retry in a few minutes.'
      : 'The token may have expired or lost access. Paste a fresh one under GitHub token.',
  };
  if (err && err.name === 'NotConfiguredError') return {
    short: 'No data repository is set.', why: msg, fix: 'Set one under Data repository.',
  };
  if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) return {
    short: "Couldn't reach GitHub.",
    why: "The request to GitHub didn't go through — offline, a flaky connection, or something blocking api.github.com.",
    fix: 'It retries every 30 seconds and when you come back online. Retry to try now.',
  };
  if (/repeated conflicts/i.test(msg)) return {
    short: 'GitHub keeps rejecting the write as a conflict.',
    why: `${msg}. Each attempt re-reads the file and re-sends, and GitHub still refuses.`,
    fix: 'Retry once; if it persists, the file in the repo may have been changed by something else.',
  };
  // By type, not by text: the message of any error that names a file contains
  // ".json", and matching on that misreported every such failure as this one.
  if (err && err.name === 'SyntaxError') return {
    short: "The file in the repo couldn't be read.",
    why: `${msg}. GitHub only returns file contents under 1 MB, or the file isn't valid JSON.`,
    fix: 'Check the size and contents of the file in the data repo.',
  };
  return { short: msg || 'Sync failed.', why: msg || 'Sync failed for an unknown reason.',
           fix: 'It retries every 30 seconds. Retry to try now.' };
}

// The block at the top of the panel. Present only while something is wrong,
// and repainted by paintBadge(), so it follows the status without a reopen.
function paintProblem() {
  const box = $('ghProblem');
  if (!box) return;
  const { status, error } = store.syncStatus();
  const bad = (status === 'pending' || status === 'error') && error;
  box.hidden = !bad;
  if (!bad) { box.textContent = ''; return; }
  const e = explainSyncError(error);
  const queued = store.cache.getQueue().length;
  box.replaceChildren(
    h('div', { class: 'gh-problem-title' },
      status === 'error' ? 'Sync needs attention' : 'Waiting to sync'),
    h('p', {}, e.why),
    h('p', { class: 'gh-problem-fix' }, e.fix),
    h('p', { class: 'muted' }, `${queued} file${queued === 1 ? '' : 's'} waiting to upload.`),
    error.name === 'ResolutionNeededError'
      ? h('button', { class: 'btn btn-sm btn-primary', id: 'ghResolve', onclick: () => window.openSyncResolver?.() }, 'Choose…')
      : h('button', { class: 'btn btn-sm', id: 'ghRetry', onclick: retrySync }, 'Retry now'));
}

async function retrySync() {
  const btn = $('ghRetry');
  if (btn) { btn.disabled = true; btn.textContent = 'Retrying…'; }
  try { await store.flushQueue(); } catch { /* push() records its own failure */ }
  paintBadge();       // rebuilds the block, so the button comes back with it
}

function renderSyncPanel() {
  const panel = $('syncPanel');
  if (!panel) return;
  panel.innerHTML = '';

  const sections = syncSections({
    store,
    toast,
    onChange: () => { paintBadge(); applyToApp(); },
    reopen: (id) => {
      const el = panel.querySelector(`.settings-section[data-section="${id}"]`);
      if (el) el.open = true;
    },
    text: {
      defaultOwner: 'rusty324',
      repoPlaceholder: 'my-library-data',
      appRepoNote: 'Use a private repo — this one is public, and anything '
                 + 'written here would be readable by anyone.',
    },
  });

  panel.appendChild(h('div', { class: 'gh-problem', id: 'ghProblem', hidden: true, role: 'status' }));

  panel.appendChild(h('div', { class: 'gh-setup' }, setupRows(store, (id) => {
    const el = panel.querySelector(`.settings-section[data-section="${id}"]`);
    if (el) el.open = true;
  })));

  for (const spec of [...sections, historySection(), disconnectSection()]) {
    if (spec.id === 'datarepo') addFolderField(spec);
    panel.appendChild(h('details', { class: 'settings-section', dataset: { section: spec.id } },
      h('summary', {},
        h('span', { class: 'sec-name' }, spec.name),
        h('span', { class: 'sec-state' }, spec.state)),
      h('div', { class: 'settings-body' }, spec.body)));
  }
  paintBadge();
}

// ─── history: what this device uploaded, and restoring an old version ──
// The push log is this device's own (ghsync/store.js logPush): one line per
// write, with what it did to the repo's copy. Restoring reads the data repo's
// commits, which hold every version every device ever pushed; what restoring
// one means for the library is js/app/sync-history.js.
const LABELS = { books: 'Books', media: 'Media', wishlist: 'Wishlist', games: 'Games' };
const when = t => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function logLine(e) {
  const what = LABELS[e.collection] || e.path;
  const counts = e.added == null
    ? `rewrote the whole file${e.rewrite ? ' (password change or full upload)' : ''}`
    : [e.added && `+${e.added} added`, e.changed && `~${e.changed} changed`, e.removed && `−${e.removed} removed`]
        .filter(Boolean).join(', ') || 'no record changes';
  const size = e.before != null && e.after != null && e.before !== e.after
    ? ` · ${e.before} → ${plural(e.after, 'record')}` : (e.after != null ? ` · ${plural(e.after, 'record')}` : '');
  // A write that took records away is what a reset looks like: flag it.
  const shrank = e.removed > 0 || (e.before != null && e.after != null && e.after < e.before);
  return h('li', { class: shrank ? 'gh-log-row gh-log-shrank' : 'gh-log-row' },
    h('span', { class: 'gh-log-when' }, when(e.at)), ' ',
    h('strong', {}, what), ` — ${counts}${size}`);
}

function historySection() {
  const log = store.pushLog();
  const logBox = h('div', { class: 'gh-log' });
  const paintLog = () => {
    const entries = store.pushLog();
    logBox.replaceChildren(entries.length
      ? h('ol', { class: 'gh-log-list', id: 'ghPushLog' }, entries.slice(0, 30).map(logLine))
      : h('p', { class: 'muted', id: 'ghPushLog' }, 'Nothing uploaded from this device yet.'));
  };
  paintLog();

  const pick = h('select', { id: 'ghHistoryCollection' },
    COLLECTIONS.map(c => h('option', { value: c }, LABELS[c])));
  const out = h('div', { class: 'gh-history', id: 'ghHistory' });
  const say = (text, bad) => out.replaceChildren(h('p', { class: bad ? 'muted hint-error' : 'muted' }, text));

  async function showVersions() {
    const collection = pick.value;
    if (!store.canSync()) { say('Connect a data repository and token first.', true); return; }
    say('Loading versions…');
    let versions;
    try { versions = await store.history(collection); } catch (e) { say(`Couldn't list versions: ${e.message}`, true); return; }
    if (!versions.length) { say(`${LABELS[collection]} has no history in the data repo yet.`); return; }
    out.replaceChildren(
      h('p', { class: 'muted' }, `The last ${plural(versions.length, 'version')} of ${LABELS[collection].toLowerCase()} in the data repo, newest first.`),
      h('ol', { class: 'gh-version-list' }, versions.map(v => h('li', { class: 'gh-version' },
        h('span', { class: 'gh-log-when' }, v.date ? when(v.date) : v.sha.slice(0, 7)), ' ',
        h('span', { class: 'muted' }, v.sha.slice(0, 7)), ' ',
        h('button', { class: 'btn btn-sm', onclick: () => preview(collection, v) }, 'Preview')))));
  }

  // The steps of a restore, shown as a bar that fills as each one finishes,
  // with what is happening now beside it. Putting the records back is quick
  // and local; the upload reads the repo, merges and writes, which is what
  // takes a while on a big library or a slow connection.
  const RESTORE_STEPS = ['Putting records back on this device', 'Uploading to the data repo', 'Done'];
  function progressBox() {
    const bar = h('progress', { id: 'ghRestoreProgress', max: RESTORE_STEPS.length - 1, value: 0 });
    const label = h('p', { class: 'muted', id: 'ghRestoreStep' });
    const box = h('div', { class: 'gh-restore-progress' }, bar, label);
    const step = (i, text) => {
      bar.value = i;
      bar.setAttribute('aria-valuetext', text || RESTORE_STEPS[i]);
      label.textContent = text || `${RESTORE_STEPS[i]}${i < RESTORE_STEPS.length - 1 ? '…' : ''}`;
    };
    return { box, step };
  }

  // Resolves once `collection`'s upload has landed in the repo ('ok'), failed
  // ('error', with the message), or is left queued: offline, no connection
  // set up, or a network failure that a later retry will send ('queued').
  function uploadSettled(collection) {
    const path = store.files[collection];
    return new Promise((resolve) => {
      let off = () => {};
      const finish = (r) => { off(); clearTimeout(timer); resolve(r); };
      const look = () => {
        const s = store.syncStatus();
        if (!store.cache.isDirty(path)) return finish({ status: 'ok' });
        if (s.status === 'error') return finish({ status: 'error', error: s.error });
        if (!s.connected || !navigator.onLine || (s.status === 'pending' && s.error)) return finish({ status: 'queued', error: s.error });
      };
      // Past this the upload carries on without the dialog waiting for it.
      const timer = setTimeout(() => finish({ status: 'slow' }), 120000);
      off = store.onChange((e) => { if (e.type === 'sync-status') look(); });
      look();
    });
  }

  async function preview(collection, v) {
    const label = v.date ? when(v.date) : v.sha.slice(0, 7);
    out.replaceChildren(h('div', { class: 'gh-restore-progress' },
      h('progress', { id: 'ghReadProgress' }),
      h('p', { class: 'muted' }, `Reading the version from ${label}…`)));
    let records;
    try { records = await store.readVersion(collection, v.sha); } catch (e) { say(`Couldn't read that version: ${e.message}`, true); return; }
    const p = window.previewRestore(collection, records);
    const name = LABELS[collection].toLowerCase();

    // Keep what was added since (the default), or go back to exactly that version.
    const keepBox = h('input', { type: 'checkbox', id: 'ghRestoreKeepNew', checked: true, disabled: !p.keptNew });
    const keepRow = h('label', { class: 'toggle-row gh-restore-keep' }, keepBox,
      p.keptNew ? `Keep the ${plural(p.keptNew, 'record')} added since this version`
                : 'Keep records added since this version (there are none)');
    const fate = h('p', { id: 'ghRestoreNewFate' });
    const summary = h('div', { class: 'gh-restore-preview', id: 'ghRestorePreview' },
      h('p', {}, `That version of ${name} has ${plural(p.total, 'record')}.`),
      h('p', {}, `Restoring it brings back ${plural(p.back.length, 'record')} that ${p.back.length === 1 ? 'is' : 'are'} gone now, `
        + `and puts ${plural(p.revert.length, 'record')} back to how ${p.revert.length === 1 ? 'it was' : 'they were'} then.`),
      h('p', {}, `${plural(p.same, 'record')} ${p.same === 1 ? 'is' : 'are'} unchanged.`),
      fate);
    const restoreBtn = h('button', { class: 'btn btn-primary', id: 'ghRestore', onclick: () => run() });
    const backBtn = h('button', { class: 'btn', onclick: showVersions }, 'Back to versions');
    const paint = () => {
      const keep = keepBox.checked;
      const changes = p.back.length + p.revert.length + (keep ? 0 : p.keptNew);
      fate.textContent = !p.keptNew ? 'Nothing has been added since.'
        : keep ? `${plural(p.keptNew, 'record')} added since ${p.keptNew === 1 ? 'stays' : 'stay'} as ${p.keptNew === 1 ? 'it is' : 'they are'}.`
        : `${plural(p.keptNew, 'record')} added since ${p.keptNew === 1 ? 'is' : 'are'} deleted, so ${name} ends up exactly as that version had ${p.total === 1 ? 'it' : 'them'}.`;
      fate.className = keep ? '' : 'hint-error';
      restoreBtn.disabled = !changes;
      restoreBtn.className = keep ? 'btn btn-primary' : 'btn btn-primary btn-danger';
      restoreBtn.textContent = !changes ? 'Nothing to restore'
        : keep ? 'Restore this version' : `Restore and delete ${plural(p.keptNew, 'record')}`;
    };
    keepBox.addEventListener('change', paint);
    paint();

    async function run() {
      const keepNew = keepBox.checked;
      const ask = `Restore ${name} from ${label}?\n\n`
        + `${plural(p.back.length, 'record')} come back and ${plural(p.revert.length, 'record')} change back. `
        + (keepNew || !p.keptNew ? ''
          : `\n\nThis also DELETES the ${plural(p.keptNew, 'record')} added to ${name} since then, on every synced device. `)
        + 'The current version stays in the repo history, so this can be undone by restoring it.';
      if (!confirm(ask)) return;
      const prog = progressBox();
      keepBox.disabled = restoreBtn.disabled = backBtn.disabled = true;
      out.appendChild(prog.box);
      prog.step(0);
      // Let the bar paint before the (synchronous) restore and re-render.
      await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
      let done;
      try { done = window.restoreVersion(collection, records, { keepNew }); } catch (e) {
        prog.step(0, `Couldn't restore: ${e.message}`); backBtn.disabled = false; return;
      }
      const what = [`${plural(done.back.length, 'record')} brought back`, `${plural(done.revert.length, 'record')} reverted`]
        .concat(done.removed.length ? [`${plural(done.removed.length, 'record')} deleted`] : []).join(', ');
      toast(`${LABELS[collection]} restored from ${label}`);
      prog.step(1);
      const up = await uploadSettled(collection);
      if (up.status === 'ok') prog.step(2, `Done: ${what}, and uploaded.`);
      else if (up.status === 'error') prog.step(1, `Restored on this device (${what}), but the upload failed: ${up.error?.message || 'see the sync status'}.`);
      else if (up.status === 'slow') prog.step(1, `Restored on this device (${what}). The upload is still running; it carries on in the background.`);
      else prog.step(1, `Restored on this device (${what}). The upload is queued and goes up once this device can reach the data repo.`);
      prog.box.classList.toggle('gh-restore-failed', up.status === 'error');
      backBtn.disabled = false;
    }

    out.replaceChildren(summary, keepRow,
      h('div', { class: 'field-row gh-restore-actions' }, restoreBtn, backBtn));
  }

  return {
    id: 'history',
    name: 'History & restore',
    state: log.length ? `last upload ${when(log[0].at)}` : '',
    body: h('div', {},
      h('p', { class: 'muted' },
        'Uploads from this device, newest first, with what each did to the copy in the data repo. '
        + 'A highlighted line removed records.'),
      logBox,
      h('div', { class: 'field-row' },
        h('button', { class: 'btn btn-sm', onclick: () => { store.clearPushLog(); paintLog(); } }, 'Clear this log')),
      h('h4', {}, 'Restore from repo history'),
      h('p', { class: 'muted' },
        'Every upload is a commit in the data repo. Pick an earlier version to bring back what it held: '
        + 'deleted or lost records come back and changed ones go back to how they were. '
        + 'Records added since are kept, unless you turn that off to go back to exactly that version.'),
      h('div', { class: 'field-row' }, pick,
        h('button', { class: 'btn', id: 'ghShowVersions', onclick: showVersions }, 'Show versions')),
      out),
  };
}

// ─── disconnecting this device ────────────────────────────────────────
// "Clear token" alone leaves the data repo, folder and password set, so the
// panel still reads as connected. This clears all of it, and ghsync's cache
// with it, back to a device that was never connected. The library itself is
// the app's own storage and stays; so does the copy in the data repo.
function disconnectSection() {
  const connected = store.hasToken() || store.hasDataRepo() || localStorage.getItem(FOLDER_KEY) != null;
  const btn = h('button', {
    class: 'btn btn-danger',
    disabled: !connected,
    onclick: () => {
      if (!confirm('Clear all sync settings on this device?\n\nThe GitHub token, data repository, folder and '
        + 'encryption password are removed, and this device stops syncing. Your library stays on this '
        + 'device, and the data repository keeps its copy.')) return;
      disconnectDevice();
      toast('Sync settings cleared — this device is local-only');
      renderSyncPanel();
    },
  }, 'Clear all sync settings');
  return {
    id: 'disconnect',
    name: 'Disconnect this device',
    state: connected ? '' : 'not connected',
    body: h('div', {},
      h('p', { class: 'muted' },
        'Removes the token, data repository, folder and encryption password from this browser, '
        + 'and stops all syncing. Your library is kept. Reconnect any time by entering them again.'),
      h('p', { class: 'muted' },
        'On an iPhone or iPad, Safari and a Home Screen icon keep separate settings: '
        + 'clear them in each one you use.'),
      h('div', { class: 'field-row' }, btn)),
  };
}

function disconnectDevice() {
  store.disconnect();
  // The folder is this app's setting, not ghsync's; back to the default.
  localStorage.removeItem(FOLDER_KEY);
  currentFolder = storedFolder();
  for (const collection of COLLECTIONS) store.files[collection] = pathFor(currentFolder, collection);
  // Re-seed the (now empty) cache from the library, as on a first start, so a
  // later reconnect merges with the repo instead of being replaced by it (#34).
  seedFromApp();
}

// The folder belongs beside owner / repo / branch, but ghsync builds that
// section itself and has no hook for a fourth input — so the field is added
// to the section it returns, rather than forking the package for it.
//
// Nothing here assumes the package's markup survives: if the row or the save
// button cannot be found, the field is appended with its own button instead
// of silently doing nothing.
const where = folder => folder ? `“${folder}”` : 'the repo root';

function addFolderField(spec) {
  const folderInput = h('input', { value: currentFolder, placeholder: 'data' });
  const field = h('div', { class: 'field' },
    h('label', {}, 'Folder'), folderInput);

  const note = h('p', { class: 'muted', style: 'margin:6px 0 0' },
    `The folder inside that repo holding this app's four JSON files. `
    + `Leave it as “data”, or name it anything you like — blank puts them at `
    + `the repo root.`);

  // Its own message line, not the shared status banner. ghsync's save handler
  // toasts "Data repo saved — syncing" once its own validate() returns, which
  // is a network round trip after this runs — so anything sent to the banner
  // here is overwritten a moment later, and a rejected folder name would
  // revert with no explanation at all.
  const msg = h('p', { class: 'muted gh-folder-msg', style: 'margin:6px 0 0' });
  const say = (text, bad) => {
    msg.textContent = text;
    msg.classList.toggle('hint-error', !!bad);
  };

  const applyFolder = () => {
    const folder = cleanFolder(folderInput.value);
    if (folder === null) {
      say(`“${folderInput.value.trim()}” is not a usable folder name — letters, `
        + `numbers, . _ - and / only. Still syncing to ${where(currentFolder)}.`, true);
      folderInput.value = currentFolder;
      return;
    }
    const change = retargetFolder(folder);
    if (!change) return;

    // The records live in the local cache and moved with the paths, so this
    // is a re-upload under new names, not a re-download. The old files are
    // left where they are: the Contents API client has no delete, and
    // removing someone's data as a side effect of renaming a field would be
    // the wrong call even if it did.
    say(`Moving to ${where(change.to)}…`);
    store.flushQueue()
      .then(() => say(change.moved.length
        ? `Now syncing to ${where(change.to)} — re-uploaded ${change.moved.length} `
          + `file${change.moved.length === 1 ? '' : 's'}. `
          + `The old ${where(change.from)} files are still in the repo; delete them there if you want.`
        : `Now syncing to ${where(change.to)}.`))
      .catch(() => say(`Folder saved, but the upload to ${where(change.to)} failed — `
                     + 'it will retry.', true));
  };

  const row = spec.body.querySelector('.field-row');
  const saveBtn = [...spec.body.querySelectorAll('button')]
    .find(b => /save/i.test(b.textContent));

  if (row && saveBtn) {
    row.appendChild(field);
    // Runs alongside ghsync's own handler on the same click. That one is
    // async and yields at its first await, so the folder is already in place
    // before it validates or refreshes.
    saveBtn.addEventListener('click', applyFolder);
  } else {
    spec.body.appendChild(h('div', { class: 'field-row' }, field,
      h('button', { class: 'btn', onclick: applyFolder }, 'Save folder')));
  }
  spec.body.appendChild(note);
  spec.body.appendChild(msg);

  spec.state = store.hasDataRepo()
    ? `${spec.state} · ${currentFolder || 'root'}`
    : spec.state;
}

window.openSyncModal = () => {
  renderSyncPanel();
  $('syncModal').classList.add('open');
};

window.closeSyncModal = () => $('syncModal').classList.remove('open');

window.handleSyncBackdrop = (e) => {
  if (e.target === $('syncModal')) window.closeSyncModal();
};

// Nothing in a module is reachable from the console or an inline handler, and
// this file already bridges to the app through globals. Exposing the store the
// same way is what makes a sync problem diagnosable on the device it happens
// on — `ghStore.syncStatus()`, `ghStore.files`, `ghStore.cache.getQueue()`.
window.ghStore = store;

// ─── the server's scan (scan/ beside the library) ─────────────────────
// scripts/nightly-scan.sh on the media server writes <folder>/scan/*.json;
// js/app/server-scan.js reads them here. The one file the app writes there
// is scan/matches.json (your answers about titles the scan was unsure of),
// which the script only reads. Plain JSON, never encrypted: the scanner
// writes it in the clear and reads it the same way.
const scanPath = name => (currentFolder ? `${currentFolder}/` : '') + `scan/${name}`;
window.ghScanFiles = {
  canSync: () => store.canSync(),
  path: scanPath,
  // -> { text, sha }, or null when the file isn't there.
  async get(name) {
    try {
      const { content, sha } = await store.client.getFile(scanPath(name));
      return { text: content, sha };
    } catch (err) {
      if (err && err.name === 'NotFoundError') return null;
      throw err;
    }
  },
  // sha: null to create. -> the new sha. Throws a ConflictError (name) when
  // the file changed since it was read.
  put: (name, text, sha, message) => store.client.putFile(scanPath(name), text, sha, message),
};

// ─── uploaded cover images ────────────────────────────────────────────
// js/app/cover-files.js keeps uploaded covers in IndexedDB and asks this
// bridge to move them to and from the data repo. They are files of their own
// beside the four collections (covers/<kind>/<name>), one writer each (the
// device that uploaded it), never rewritten: a new upload is a new name.
// With a sync password set they are stored encrypted, as a JSON envelope
// (.json) around { type, data: base64 } — the same crypto as the library.
const coverPath = rel => (currentFolder ? `${currentFolder}/` : '') + rel;
const b64 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = str => Uint8Array.from(atob(str), c => c.charCodeAt(0));
const coverPassword = () => (store.encryption().enabled ? localStorage.getItem('booklogger.enc.pw') : null);

window.ghCoverFiles = {
  canSync: () => store.canSync(),
  encrypted: () => store.encryption().enabled,
  // -> resolves once the file is in the repo (or already was).
  async put(rel, bytes, type) {
    const path = coverPath(rel);
    let payload = bytes;
    if (rel.endsWith('.json')) {
      const pw = coverPassword();
      if (!pw) throw new Error('No sync password for an encrypted cover');
      const env = await encryptJson({ type, data: b64(bytes) }, pw);
      payload = new TextEncoder().encode(JSON.stringify(env));
    }
    try {
      await store.client.putBytes(path, payload, null, `Cover ${rel}`);
    } catch (err) {
      // A retry after a lost response finds it there already: that is success.
      try { await store.client.getBytes(path); return; } catch { throw err; }
    }
  },
  // -> the file names in a folder ([] when it doesn't exist yet).
  async list(relDir) {
    return (await store.client.listDir(coverPath(relDir))).map(f => f.name);
  },
  // -> { bytes, type } ; throws when absent or unreadable.
  async get(rel) {
    const { bytes } = await store.client.getBytes(coverPath(rel));
    if (!rel.endsWith('.json')) return { bytes, type: rel.endsWith('.png') ? 'image/png' : 'image/jpeg' };
    const env = JSON.parse(new TextDecoder().decode(bytes));
    if (!isEnvelope(env)) return { bytes: unb64(env.data), type: env.type };
    const pw = coverPassword();
    if (!pw) throw new Error('locked');
    const { type, data } = await decryptJson(env, pw);
    return { bytes: unb64(data), type };
  },
};

// ─── start ────────────────────────────────────────────────────────────
seedFromApp();
store.init();          // background refresh, cross-tab, offline retry
// Covers picked while offline or before sync was set up go up once it can.
window.flushCoverUploads?.();
window.refreshCustomIcons?.();
store.onChange(e => {
  if (e.type === 'sync-status' && e.status === 'ok') { window.flushCoverUploads?.(); window.refreshCustomIcons?.(); }
});
paintBadge();

// ─── coming back to the app ───────────────────────────────────────────
// A Home Screen app is resumed, not reloaded, so "refresh at startup" could
// be days old — and a device editing a stale copy is the one that causes
// conflicts. Pull again (and retry anything queued) when the app returns to
// the front, at most once a minute.
let lastForegroundSync = Date.now();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || Date.now() - lastForegroundSync < 60000) return;
  lastForegroundSync = Date.now();
  store.flushQueue().then(() => store.refresh()).catch(() => {});
});

// ─── offline start ────────────────────────────────────────────────────
// sw.js keeps the app's own files as they are fetched (network first, so a
// deploy is never stale) and serves them when there is no connection. It
// never touches api.github.com.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => { /* http or private mode */ });
  navigator.serviceWorker.ready.then((reg) => reg.active?.postMessage({
    type: 'precache',
    urls: [location.href.split('#')[0], ...performance.getEntriesByType('resource').map((e) => e.name)],
  })).catch(() => {});
}
