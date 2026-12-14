# ghsync — notes for Claude Code

Instructions for an agent wiring this package into a static site. `README.md`
next to this file is the human version; read it for the why, read this for the
how. This file is named `CLAUDE.md` rather than `README-claude.md` because
Claude Code loads `CLAUDE.md` automatically when working in this directory —
keep the name if you copy the folder elsewhere.

**What ghsync does:** gives a static site (GitHub Pages, no backend, no build
step) a private, synced, offline-capable data store, by reading and writing
JSON files in a *separate private GitHub repo* through the Contents API.

**Scope of this doc:** integrating the package, extending it, and testing it.
If you are changing this app's own features, the app-specific layer is
`js/app/` and `js/scanner/` — plus `sync.js` at the repo root, the module
that creates the store and bridges it to those classic scripts — not this
folder. (Those two directories used to be single files, `app.js` and
`scanner.js`; they were split into several smaller classic scripts each for
readability, with no change to how any of it runs — see the header comment
in `js/app/app-init.js` for how the pieces fit together.)

**Provenance:** this package was vendored in from another project (a fitness
tracker) and its docs still describe that project in places. Where they did,
they have been corrected to this repo. What did *not* come across is the test
suite it refers to: `tests/run.mjs`, `tests/lib.mjs`, `tests/ghsync-package.mjs`
and `tests/crypto-drift.mjs` do not exist here. This repo's own Playwright
suites live in `tests/` (see the root `CLAUDE.md`), and several of them drive
this package against a stubbed GitHub — see Testing below before changing
`store.js`.

## Files

| File | Read it when |
|---|---|
| `store.js` | Always. `createStore()` is the whole core: reads, writes, push, merge, refresh, encryption. ~400 lines, worth reading end to end. |
| `settings-ui.js` | Wiring the repo/token/password UI, or changing its copy. |
| `github-api.js` | Touching auth, error types, or adding an API call. |
| `cache.js` | Namespaced localStorage. With `createStore({ cacheSource })` a path's content is read from and written through the app instead of copied (this app's four collections, see `../sync.js`); its key then holds only `"1"`, plus a per-record hash shadow (`<ns>.shadow.<path>`) for edit tracking. |
| `crypto.js` | Never edit casually — see invariant 5. |
| `example/` | Copy this as the starting point for a new app. Runs standalone from any static server. |
| `../sync.js` | Wiring this app to the store: the bridge, and which collections map to which repo paths. |

## Integration recipe

Five steps. Do them in order; do not stop after step 3 (an app with no
Settings UI cannot be configured by its user, and is therefore local-only
forever).

1. Copy the whole `ghsync/` folder to the project root. Do not rename files;
   the modules import each other by relative path.
2. Create the store once, in a module the whole app imports:

   ```js
   import { createStore } from './ghsync/store.js';

   export const store = createStore({
     appId: 'notes',                       // unique per app on the origin
     files: { notes: 'data/notes.json' },  // collection -> path in the data repo
     encrypted: ['notes'],                 // omit if the data isn't personal
   });
   ```
3. Use it: `store.get('notes')` (sync, cache-first, always an array),
   `await store.upsert('notes', record)`, `await store.remove('notes', id)`,
   `store.onChange(handler)`. Records are plain objects with a string `id`.
4. Render the settings sections and a status badge:

   ```js
   import { syncSections, setupRows, badgeState } from './ghsync/settings-ui.js';

   for (const spec of syncSections({ store, toast, onChange: rerender })) {
     // spec = { id, name, state, body }: wrap body in whatever chrome you use
   }
   ```
   Include `ghsync.css` only if the app has no styles for `.btn` / `.field` /
   `.field-row` / `.muted` / `.list-row`.
5. Call `store.init()` once at startup (background load, cross-tab sync,
   offline retry). Then write a test — see Testing below.

`example/app.js` is exactly this, complete, in ~90 lines. Prefer adapting it
over writing from scratch.

## API

`createStore(opts)` options: `appId` and `files` are required; `encrypted`,
`encryptPath(path)`, `migrate` (`{collection: fn}`, applied on read),
`defaultRepo`, `extraPaths()`, `onRefresh()`, `retryMs`,
`holdFirstMerge(collection, local, remote)` are optional. Full
descriptions are in the JSDoc at the top of `store.js`.

Returned:

- Data — `get(collection)` sync; `save(collection, records)`,
  `upsert(collection, record)`, `remove(collection, id)` all async.
- Config — `getDataRepo/setDataRepo/hasDataRepo`, `getToken/setToken/hasToken`,
  `setPassword`, `encryption()` → `{enabled, locked}`.
- Status — `onChange(fn)` → unsubscribe; `syncStatus()` →
  `{status, error, connected}` where status is `'local' | 'ok' | 'pending' |
  'error'`; `refreshStatus()`, `canSync()`, `emit(event)`.
  Events: `{type:'changed', collection}`, `{type:'sync-status', status, error}`
  and `{type:'needs-resolution', collection, path}`.
- Sync — `refresh()`, `flushQueue()`, `rewriteEncryptedFiles(collections?)`,
  `pushAllData()`, `init()`, `disconnect()` (forgets token, repo, password and
  the whole cache; `get()` then returns `[]` meaning "nothing cached" — never
  apply that to the app as data).
- First sync — with `holdFirstMerge`, the first write of a collection to a
  repo that already has that file (no sha known here) is preceded by a read;
  if `holdFirstMerge` returns true the write is **held**: nothing is sent,
  status is `'pending'` with a `ResolutionNeededError`, and
  `needs-resolution` is emitted. `pendingResolutions()` →
  `[{collection, path, remote}]`; `resolve(path, records)` makes `records`
  this device's copy against the held sha and pushes them (or writes nothing
  if they are the remote's own). When it returns false, the write merges at
  once and learns the sha. This app's resolver is `js/app/sync-resolver.js`.
- History — `pushLog()` → this device's last 100 writes, newest first:
  `{at, path, collection, added, changed, removed, before, after}`
  (counts against what the repo held just before, which every collection
  write reads first; null only for an app-owned path written without a merge.
  Entries from before password changes and full uploads read first may carry
  `rewrite: true` and null counts). Kept under `<appId>.pushlog`, and on purpose not
  cleared by `disconnect()`; `clearPushLog()` empties it. `history(collection)`
  → the file's commits `[{sha, date, message}]`; `readVersion(collection, sha)`
  → its records at that commit. Restoring is the app's job
  (`js/app/sync-history.js`), through an ordinary save.
- Escape hatches for app-owned paths — `readFile(path)`, `writeFile(path, data)`,
  `refreshDir(dir, nameMatch)` → `{paths, changed}`, `push(path, collection)`,
  `client`, `cache`, `serializeFile`, `deserializeFile`, `isEncryptedPath`, `files`.

`github-api.js` exports `makeClient`, `createTokenStore`, and the error classes
`NotConfiguredError`, `AuthError`, `NotFoundError`, `ConflictError` —
distinguish these by `instanceof`, never by message text.

`crypto.js` exports `encryptJson`, `decryptJson`, `isEnvelope`, `DecryptError`.
It is isomorphic (WebCrypto only), so Node workflows can import the same file.

## Invariants — do not break these

1. **One writer per file.** Every path in the data repo has exactly one writer:
   this browser, or one workflow, never both. If a workflow writes
   `data/activities/`, the browser writes `data/imported/` instead, and
   decisions *about* the workflow's records (edits, links, hidden flags) go in
   a separate browser-owned overlay merged on read. Breaking this reintroduces
   the one conflict class ghsync cannot resolve.
2. **`appId` namespaces everything.** Never hardcode a localStorage key, and
   never reuse another app's `appId` on the same origin — `you.github.io` is
   one origin for every project you host there.
3. **Personal data never goes in the public app repo.** `defaultRepo` stays
   `null` so an unconfigured app is local-only rather than writing somewhere
   public. Never commit a `data/` folder to the app repo; gitignore it.
4. **The token stays out of the DOM.** It lives in localStorage and goes only
   to `api.github.com`. Never render it back into an input's value, log it, or
   put it in a URL.
5. **`crypto.js` copies must stay byte-identical.** If a workflow in the data
   repo also encrypts, it imports its own copy of this exact file. Change one,
   change both, and keep a test asserting equality (there is no such test in
   this repo — the original lived in the project this package came from).
   Drift means one side silently cannot read the other's files.
6. **No build step, no CDN, no dependencies.** Pages serves these files
   verbatim. Vendor anything you need instead of adding `<script src=cdn>`.
7. **Reads are synchronous, writes are not.** `get()` returns the cache
   immediately; `save/upsert/remove` resolve when the push has been *attempted*
   (offline, it queues). Await them before asserting anything about the remote.

## Extending

- **Sharded or workflow-written data** (one file per month, say) stays out of
  `files`. Pull it with `refreshDir(dir, name => re.test(name))` from an
  `onRefresh` hook, read/write individual paths with `readFile`/`writeFile`,
  claim them in `encryptPath` if they are personal, and list them in
  `extraPaths()` so encryption migrations and `pushAllData()` cover them.
  `sync.js` at this repo's root is a worked example of the bridge, though this
  app has no sharded or workflow-written data yet.
- **New collection**: add it to `files`, add it to `encrypted` if personal,
  and that's it — the queue, merge, refresh, and seeding all pick it up.
- **New GitHub call**: add it to `makeClient` so it inherits `headers()`,
  `check()`, and the configured-repo guard.
- **Different UI**: `syncSections` returns specs, not markup. Restyle by
  wrapping `spec.body`; reword through the `text` option (`defaultOwner`,
  `repoPlaceholder`, `appRepoNote`, `tokenScopeNote`, `privacyLocked`,
  `privacyOn`, `privacyOff`) rather than forking the file.

## Testing

There is no build and no unit-testable seam worth mocking; test through the
real page in Chromium.

The suites in `tests/suites/` that guard this package: `sync-basics` (nothing
sent before a repo and token, only the private repo is ever addressed, the
offline queue, another device's change arriving), `sync-status` (every failure
mode and what the panel says, `null` remote files, sha conflicts merging by
id) and `sync-large-files` (real-sized libraries, plain and encrypted). They
drive a real page with `page.route('https://api.github.com/**', …)` acting as
a fake GitHub with real sha semantics. If you change the core, extend them.

Whatever else you change, keep these covered: nothing is sent to GitHub before
a repo *and* a token exist; every request targets the private repo and never
the app repo; an offline write queues and flushes on reconnect; a 409 merges
both sides by id instead of clobbering; encrypted files leave no plaintext in
the PUT body.

## Failure modes you will actually hit

- **`NotConfiguredError`** — no data repo set. Expected in local-only mode;
  handle it, don't let it surface as a toast on every write.
- **`{locked: true}` / `encryption().locked`** — a file is encrypted with a
  password this browser doesn't have. ghsync keeps the old cache and old sha
  and retries later; never overwrite a locked file, that destroys data.
- **Status stuck on `pending`** — the queue is non-empty. Usually offline, an
  expired token (`AuthError` → `'error'`), or a repo that no longer exists.
- **Status stuck on `pending` with `ResolutionNeededError`** — a first sync is
  held for a decision. Nothing retries it; only `resolve()` releases it.
- **A deleted record reappearing** — the merge is per id with local winning, so
  a delete on one device can be resurrected by another device's stale copy.
  Accepted trade-off for a single-user tool; use a tombstone field if it
  matters.
- **Large files** — the Contents API inlines file content only below ~1 MB.
  `getFile`/`getBytes` fall back to a raw read (`Accept:
  application/vnd.github.raw+json`, up to 100 MB) when `content` is empty, and
  keep the sha from the metadata response for the next PUT. A file that claims
  a size but reads back empty throws rather than parsing as an empty list.
  Writes are also capped at 100 MB, but the whole collection is one request
  and one localStorage entry, so shard long before that.
- **A stale device cannot shrink the repo** — `push()` reads the repo's file
  before every write and `mergeRemote()` only ever *adds* to it: a record the
  repo has survives unless this device's list carries its tombstone, whatever
  this device's sha, shadow or queue say. If the repo already has everything,
  nothing is sent. This holds for re-encrypting (setting, changing or
  removing the password) and for `pushAllData()` too: they go through the
  same read and merge, and a path that was not dirty counts as having no local
  edits, so a stale page takes the repo's copy rather than writing its own.
  A password change reads the old envelopes with the replaced password, which
  the store keeps in memory for that page's lifetime (`setPassword`).
- **Edits reverted by a merge** — two live copies of one id combine field by
  field in `mergeFields()`: a record's `_ts: { field: ms }` says when each
  field was last edited, and the later stamp has the field. Unstamped fields
  and ties go to this device's copy, the whole-record rule from before, so
  data written before stamps existed merges exactly as it did. The app owns
  the stamps (`js/app/state.js` `stampChanges`, key `fieldStamps`): it stamps
  only the fields a save changed, never derived data such as found covers,
  and strips `_ts` from what it applies.
- **Undone deletions** — a live record with `restoredAt` later than a
  tombstone's `deletedAt` beats it in `mergeRemote()` (and an older tombstone
  loses to it); a newer delete wins again. The app owns that field
  (`js/app/state.js`, `js/app/undo.js`).
- **GitHub keeps history** — deleting data in the app does not remove it from
  earlier commits. Only deleting the data repo really erases it. The sync
  panel's "History & restore" section reads that history (`history()`,
  `readVersion()`); `sync-history` is its suite.
