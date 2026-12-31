// ghsync — a GitHub-backed private data store for static sites.
//
// One factory call gives you cache-first reads, write-through saves with
// sha-checked PUTs, an offline dirty queue, background refresh, per-record
// conflict merging, and optional password encryption. Nothing here is
// specific to any app: pass your own collections and it works.
//
// Write ownership (the reason browser/Actions conflicts can't happen):
// every repo file must have exactly one writer. The browser owns everything
// in `files`; if a workflow in the data repo writes other paths, keep those
// paths out of `files` and read them through readFile()/refreshDir().
// The merge path below only ever handles browser-vs-browser (second device
// or tab) conflicts, merged per record id with local dirty records winning.
// Note: a record deleted locally can resurrect from such a merge; accepted
// for a single-user tool.
//
// The first write of a path to a repo is different: this browser has never
// seen that file, so "local wins" would mean a library that happened to be
// here overriding the repo's. With `holdFirstMerge`, that write is held
// instead when the app says the two sides differ, and nothing is sent until
// the app decides how to combine them and calls resolve().

import { createCache } from './cache.js';
import {
  makeClient, createTokenStore, ConflictError, NotFoundError, AuthError, NotConfiguredError,
} from './github-api.js';
import { encryptJson, decryptJson, isEnvelope } from './crypto.js';

export { ConflictError, NotFoundError, AuthError, NotConfiguredError };

// A first write held for the app to decide on (see holdFirstMerge). Not a
// failure: the status stays 'pending' with this as its error, so the UI can
// say what is waiting.
// The field a record's per-field edit times travel in (see mergeFields).
export const STAMPS = '_ts';
const stampsOf = (r) => {
  const s = r && r[STAMPS];
  return s && typeof s === 'object' && !Array.isArray(s) ? s : null;
};

// What a file that should be a list of records holds instead, for an error
// message: enough to tell an export, another tool's file and a damaged one
// apart without opening the repo.
export function describeShape(data) {
  if (data === null) return 'null';
  if (typeof data === 'string') return `a text string (${data.length} characters)`;
  if (typeof data !== 'object') return `a ${typeof data}`;
  const keys = Object.keys(data);
  if (!keys.length) return 'an empty JSON object';
  const shown = keys.slice(0, 6).map((k) => `"${k}"`).join(', ');
  return `a JSON object with ${keys.length === 1 ? 'the key' : 'the keys'} ${shown}${keys.length > 6 ? ', …' : ''}`;
}

// A repo file's text as JSON. One that will not parse is reported in words a
// person can act on, still as a SyntaxError so every caller treats it as the
// unretryable failure it is (and none ever writes over it). A file that ends
// mid-value was most likely cut off; the repo's history holds the versions
// before that.
export function parseRepoFile(path, text) {
  try {
    return JSON.parse(text);
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
    const bytes = new TextEncoder().encode(text).length;
    const tail = String(text).trimEnd();
    const cut = tail && !/[\]}]$/.test(tail);
    throw new SyntaxError(cut
      ? `${path} in the data repo looks cut off: it ends mid-record after ${bytes} bytes. `
        + 'Nothing was written over it. Restore an earlier version of it from the repo history.'
      : `${path} in the data repo isn't valid JSON (${bytes} bytes; ${e.message}). Nothing was written over it.`);
  }
}

export class ResolutionNeededError extends Error {
  constructor(collection) {
    super(`${collection}: this device and the data repo differ; choose how to combine them`);
    this.name = 'ResolutionNeededError';
    this.collection = collection;
  }
}

/**
 * @param {object} opts
 * @param {string}   opts.appId       localStorage namespace, e.g. 'notes'.
 * @param {object}   opts.files       collection -> repo path, all browser-owned.
 * @param {string[]} [opts.encrypted] collections encrypted when a password is set.
 * @param {(path:string)=>boolean} [opts.encryptPath] extra predicate for
 *                   app-owned paths outside `files` (e.g. month shards).
 * @param {object}   [opts.migrate]   collection -> (record)=>record, applied on read.
 * @param {object}   [opts.defaultRepo] {owner, repo, branch} or null for local-only.
 * @param {()=>string[]} [opts.extraPaths] app-owned repo paths to include when
 *                   re-encrypting or seeding a new repo.
 * @param {()=>Promise<boolean>} [opts.onRefresh] called at the end of refresh();
 *                   return true if it changed anything.
 * @param {number}   [opts.retryMs]   dirty-queue retry interval (0 disables).
 * @param {(collection:string, local:object[], remote:object[])=>boolean} [opts.holdFirstMerge]
 *                   asked before the first write of a collection to a repo
 *                   that already has that file: return true to hold it for
 *                   resolve() rather than merging automatically.
 * @param {(data:any, collection:string)=>any} [opts.unwrap] maps what a
 *                   collection's file holds to its list of records: return
 *                   the list for a shape the app knows (an export it wrote
 *                   that was put in the repo by hand, say), anything else
 *                   unchanged. Applied on every read, so the next push
 *                   writes the file back as a plain list.
 */
export function createStore(opts) {
  const {
    appId,
    files,
    encrypted = [],
    encryptPath = () => false,
    migrate = {},
    defaultRepo = null,
    extraPaths = () => [],
    onRefresh = async () => false,
    retryMs = 30000,
    holdFirstMerge = null,
    cacheSource = () => null,
    unwrap = (data) => data,
  } = opts;

  const REPO_KEY = `${appId}.datarepo`;
  const PW_KEY = `${appId}.enc.pw`;
  const cache = createCache(appId, { source: cacheSource });
  const tokens = createTokenStore(`${appId}.pat`);

  // ---------- data repository ----------
  // Personal data lives in a separate PRIVATE repo, never the public one that
  // serves the app. It's configured at runtime so switching repos needs no
  // redeploy; the client reads this getter on every call, so a change in
  // Settings takes effect immediately.

  function getDataRepo() {
    try {
      const stored = JSON.parse(localStorage.getItem(REPO_KEY));
      if (stored?.owner && stored?.repo) return { branch: 'main', ...stored };
    } catch {
      // fall through to the default
    }
    return defaultRepo;
  }

  function setDataRepo(cfg) {
    if (cfg?.owner && cfg?.repo) {
      localStorage.setItem(REPO_KEY, JSON.stringify({
        owner: cfg.owner.trim(),
        repo: cfg.repo.trim(),
        branch: (cfg.branch || 'main').trim(),
      }));
    } else {
      localStorage.removeItem(REPO_KEY);
    }
  }

  function hasDataRepo() {
    const c = getDataRepo();
    return !!(c?.owner && c?.repo);
  }

  // Remote sync needs both a token and a destination.
  const canSync = () => tokens.has() && hasDataRepo();

  const client = makeClient(getDataRepo, tokens);
  const listeners = new Set();
  let status = 'local'; // 'local' | 'ok' | 'pending' | 'error'
  let lastError = null;

  // ---------- encryption (optional password) ----------
  // When a password is set, the `encrypted` collections (and anything
  // encryptPath() claims) are written as AES-GCM envelopes — see crypto.js.
  // The local cache is always plaintext: the device is trusted, same as the PAT.

  const lockedPaths = new Set(); // envelopes we couldn't decrypt (no/wrong password)
  const held = new Map();        // path -> { collection, remote, sha, error } awaiting resolve()
  const password = () => localStorage.getItem(PW_KEY) || '';
  // Passwords this page replaced, kept in memory only. A password change or
  // removal reads the repo's files before rewriting them (push() merges
  // first), and those files are still encrypted under the old password.
  const retired = [];

  function setPassword(pw) {
    const old = password();
    if (old && old !== pw && !retired.includes(old)) retired.unshift(old);
    if (pw) localStorage.setItem(PW_KEY, pw);
    else localStorage.removeItem(PW_KEY);
  }

  function encryption() {
    return { enabled: !!password(), locked: lockedPaths.size > 0 };
  }

  const encryptedPaths = () => encrypted.map((c) => files[c]);
  function isEncryptedPath(path) {
    return encryptedPaths().includes(path) || encryptPath(path);
  }

  // Repo-file (de)serialization boundary — the ONLY place ciphertext exists.
  async function serializeFile(path, data) {
    // A collection nothing has been saved to yet is empty, not null: a literal
    // `null` in the repo is a file that parses fine and then breaks every
    // merge against it, which is a permanent "pending sync".
    const value = data ?? [];
    const body = password() && isEncryptedPath(path) ? await encryptJson(value, password()) : value;
    return JSON.stringify(body, null, 2) + '\n';
  }

  // -> { data } on success, { locked: true } when an envelope can't be opened.
  // `stale: true` marks an envelope that only a retired password opened: its
  // content is readable, but the file still has to be rewritten.
  async function deserializeFile(path, parsed) {
    const collection = Object.keys(files).find((k) => files[k] === path);
    const shape = (data) => (collection ? unwrap(data, collection) : data);
    if (!isEnvelope(parsed)) {
      lockedPaths.delete(path);
      return { data: shape(parsed) };
    }
    const tries = [password(), ...retired].filter(Boolean);
    for (const [i, pw] of tries.entries()) {
      try {
        const data = shape(await decryptJson(parsed, pw));
        lockedPaths.delete(path);
        return i === 0 && pw === password() ? { data } : { data, stale: true };
      } catch {
        // try the next one, then fall through to locked
      }
    }
    lockedPaths.add(path);
    return { locked: true };
  }

  function emit(event) {
    for (const fn of listeners) fn(event);
  }

  function setStatus(s, err = null) {
    status = s;
    lastError = err;
    emit({ type: 'sync-status', status: s, error: err });
  }

  function onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function syncStatus() {
    return { status, error: lastError, connected: canSync() };
  }

  // Recompute the badge state from current settings. Called after the token or
  // data repo changes so the UI reflects it immediately, rather than staying
  // stale until the next sync happens to run.
  function refreshStatus() {
    setStatus(canSync() ? (cache.getQueue().length ? 'pending' : 'ok') : 'local');
  }

  // ---------- reads ----------

  function get(collection) {
    const data = cache.getData(files[collection]) ?? [];
    const fn = migrate[collection];
    return fn ? data.map(fn) : data;
  }

  // ---------- writes ----------

  // Which record ids differ between two versions of a collection: added,
  // changed or removed. null when a record has no id to track it by.
  function changedIds(before, after) {
    const key = (list) => {
      const m = new Map();
      for (const r of Array.isArray(list) ? list : []) {
        if (!r || typeof r !== 'object' || r.id == null || r.id === '') return null;
        m.set(r.id, JSON.stringify(r));
      }
      return m;
    };
    const a = key(before);
    const b = key(after);
    if (!a || !b) return null;
    const out = [];
    for (const [id, json] of b) if (a.get(id) !== json) out.push(id);
    for (const id of a.keys()) if (!b.has(id)) out.push(id);
    return out;
  }

  function changedFromShadow(shadow, after) {
    const out = [];
    const seen = new Set();
    for (const r of Array.isArray(after) ? after : []) {
      if (!r || r.id == null || r.id === '') return null;
      seen.add(String(r.id));
      if (shadow[r.id] !== cache.shadowValue(r)) out.push(r.id);
    }
    for (const id of Object.keys(shadow)) if (!seen.has(id)) out.push(Number.isFinite(+id) && String(+id) === id ? +id : id);
    return out;
  }

  async function save(collection, records) {
    const path = files[collection];
    // Remember which records this save touched, so a conflict merge lets
    // only those win (mergeRemote). A path already queued without a list —
    // seeded, moved to another folder, resolved — stays untracked.
    const wasDirty = cache.isDirty(path);
    const tracked = wasDirty ? cache.getDirtyIds(path) : [];
    let changed = null;
    if (tracked && cache.isSourced(path)) {
      // The app already changed its own records, so get() would read the
      // new state as "before". Compare against the shadow of what was
      // last stored instead; no shadow means it isn't known.
      const shadow = cache.getShadow(path);
      if (shadow) changed = changedFromShadow(shadow, records);
    } else if (tracked) {
      changed = changedIds(cache.getData(path), records);
    }
    try {
      cache.setData(path, records);
    } catch (e) {
      // localStorage is full: the sync copy was NOT updated. Say so — the
      // caller swallows rejections, and a green badge here would be a lie.
      if (e?.name !== 'QuotaExceededError' && e?.name !== 'NS_ERROR_DOM_QUOTA_REACHED' && e?.code !== 22) throw e;
      const err = new Error(`Browser storage is full — couldn't keep ${path} for syncing. Free some space (large cover images are the usual cause), then edit again.`);
      err.name = 'StorageFullError';
      setStatus('error', err);
      throw err;
    }
    cache.markDirty(path);
    cache.setDirtyIds(path, tracked && changed ? [...new Set([...tracked, ...changed])] : null);
    emit({ type: 'changed', collection });
    await push(path, collection);
  }

  async function upsert(collection, record) {
    const records = get(collection).slice();
    const i = records.findIndex((r) => r.id === record.id);
    if (i >= 0) records[i] = record;
    else records.push(record);
    await save(collection, records);
  }

  async function remove(collection, id) {
    await save(collection, get(collection).filter((r) => r.id !== id));
  }

  // One push per file at a time. Saves come faster than GitHub answers (Save
  // & next through a series, on a phone network), and each save used to start
  // a push of its own beside the last. The first to finish then forgot every
  // edited id (clearDirty), also those of saves it never sent, so a later
  // merge took the repo's old copy of those records over this device's edits
  // — in the repo and in the app. Now a push asked for while one is on the
  // network is folded into it: that one runs once more when it ends, reading
  // the repo afresh, and only a run that nothing was saved during forgets the
  // edited ids. A burst of saves costs a commit or two instead of one each.
  const pushing = new Map();   // path -> { promise, again }
  let pushAsks = 0;            // every push() call; a run compares it before and after

  function push(path, collection) {
    pushAsks++;
    const run = pushing.get(path);
    if (run) { run.again = true; return run.promise; }
    const entry = { again: false };
    entry.promise = (async () => {
      try {
        let ok;
        do {
          entry.again = false;
          ok = await pushOnce(path, collection);
        } while (ok && entry.again);
      } finally {
        pushing.delete(path);
      }
    })();
    pushing.set(path, entry);
    return entry.promise;
  }

  // -> true when the file ended up in step with the repo (written, or already
  // the same); false when it is left queued (offline, held, an error).
  async function pushOnce(path, collection) {
    if (!canSync() || !navigator.onLine) {
      setStatus(canSync() ? 'pending' : 'local');
      return false;
    }
    if (held.has(path)) { setStatus('pending', held.get(path).error); return false; }
    setStatus('pending');
    // Saved again while this run was on the network: what it sent may not hold
    // that save, so the file stays dirty, with every edited id, for the next run.
    const asked = pushAsks;
    const done = () => { if (pushAsks === asked) cache.clearDirty(path); };
    try {
      // Never written to this repo from here (no sha): look before writing.
      if (holdFirstMerge && collection && cache.getSha(path) == null) {
        const first = await holdIfDifferent(path, collection);
        if (first === 'held') return false;
        // Otherwise the merge below reads it again, and learns the sha.
      }
      // Read before every write. The sha only proves this device's idea of the
      // repo's version, and it is kept in storage that other tabs share and
      // that a long-idle device holds from long ago; the repo's own content is
      // what a write must be reconciled with. The merge only ever ADDS to what
      // the repo has (a deletion is a tombstone), so no write can shrink it.
      // If the repo already has everything, nothing is sent. Re-encrypting
      // and seeding go through here too: they used to skip this read, and a
      // page holding an old library wrote it over the repo's.
      //
      // What is sent is the merge's result. The cache's copy is preferred
      // when it holds the same records (a source-backed cache returns them
      // as the app normalized them), but a source-backed cache need not take
      // the merged records at all, and then re-reading it would send the
      // app's old copy after all.
      const toSend = (merged) => {
        const c = cache.getData(path);
        return Array.isArray(c) && sameIds(c, merged) ? c : merged;
      };
      // What the repo held before this write, for the push log.
      let before;
      let records = null;
      if (collection) {
        const m = await mergeRemote(path, collection);
        before = m.remote ?? [];
        if (m.inSync) {
          done();
          setStatus(cache.getQueue().length ? 'pending' : 'ok');
          return true;
        }
        records = toSend(m.merged);
      }
      for (let attempt = 0; attempt < 3; attempt++) {
        const content = await serializeFile(path, records ?? cache.getData(path));
        try {
          const sha = await client.putFile(path, content, cache.getSha(path), `Update ${path}`);
          cache.setSha(path, sha);
          done();
          logPush(path, collection, before, records ?? cache.getData(path));
          setStatus(cache.getQueue().length ? 'pending' : 'ok');
          return true;
        } catch (e) {
          if (!(e instanceof ConflictError)) throw e;
          const m = await mergeRemote(path, collection);
          before = m.remote ?? [];
          records = toSend(m.merged);
        }
      }
      throw new Error(`Gave up pushing ${path} after repeated conflicts`);
    } catch (e) {
      // A 404 on a WRITE means the repo or branch is unreachable with this
      // token — GitHub answers 404, not 403, for a private repo the token
      // cannot see. Retrying will not change that, so it is an error the user
      // has to act on, not a "pending" that looks like it will resolve.
      // A remote file that will not parse (damaged; files past the Contents API's 1 MB
      // inline limit are re-read raw by the client) surfaces here when a push has to merge with it —
      // the same unretryable failure refresh() reports, so the same status.
      if (e instanceof AuthError || e instanceof NotFoundError || e instanceof SyntaxError || e?.name === 'ShapeError') setStatus('error', e);
      else setStatus('pending', e); // network or transient: stays queued
      return false;
    }
  }

  // ---------- push log ----------
  // A short record, kept on this device only, of every write it made to the
  // data repo: when, which file, and how many records that write added,
  // changed and removed compared with what the repo held just before. It is
  // what tells, after the fact, which device shrank or reverted a library —
  // and it survives disconnect() on purpose, since that is when it is wanted.
  // A tombstone counts as removed; a record coming back from one as added.
  const LOG_KEY = `${appId}.pushlog`;
  const LOG_MAX = 100;

  function pushLog() {
    try {
      const l = JSON.parse(localStorage.getItem(LOG_KEY));
      return Array.isArray(l) ? l : [];
    } catch {
      return [];
    }
  }

  function clearPushLog() {
    localStorage.removeItem(LOG_KEY);
  }

  // Live records by id. null when a record has no id to match it by.
  function liveById(list) {
    const m = new Map();
    for (const r of Array.isArray(list) ? list : []) {
      if (!r || typeof r !== 'object' || r.id == null) return null;
      if (!r.deleted) m.set(r.id, JSON.stringify(r));
    }
    return m;
  }

  // -> { added, changed, removed, before, after }; counts are null when the
  // repo's previous content is unknown (an app-owned path written without a
  // merge) or records lack ids.
  function diffCounts(before, after) {
    const b = before === undefined ? null : liveById(before);
    const a = liveById(after);
    const out = { added: null, changed: null, removed: null, before: b ? b.size : null, after: a ? a.size : null };
    if (!a || !b) return out;
    out.added = 0; out.changed = 0; out.removed = 0;
    for (const [id, json] of a) {
      if (!b.has(id)) out.added++;
      else if (b.get(id) !== json) out.changed++;
    }
    for (const id of b.keys()) if (!a.has(id)) out.removed++;
    return out;
  }

  function logPush(path, collection, before, after) {
    const entry = { at: Date.now(), path, collection: collection || null, ...diffCounts(before, after) };
    const log = [entry, ...pushLog()].slice(0, LOG_MAX);
    try {
      localStorage.setItem(LOG_KEY, JSON.stringify(log));
    } catch {
      // Storage is full: the log is a diagnostic, never worth failing a push for.
    }
  }

  // ---------- history (the data repo's own commits) ----------
  // Every push is a commit, so the repo already holds every version of every
  // file. These read it; putting an old version back is the app's job, since
  // only the app knows how its records combine (see js/app/sync-history.js).

  // -> [{ sha, date, message }], newest first.
  async function history(collection, perPage = 30) {
    const path = files[collection];
    if (!path) throw new Error(`Unknown collection ${collection}`);
    return client.listCommits(path, perPage);
  }

  // The collection's records as they were at commit `ref`, decrypted with the
  // current password. Throws when the file did not exist then, is not a list,
  // or is encrypted with a password this device does not have.
  async function readVersion(collection, ref) {
    const path = files[collection];
    if (!path) throw new Error(`Unknown collection ${collection}`);
    const f = await client.getFile(path, ref);
    // deserializeFile() records whether the path is locked; an old version
    // says nothing about the live file, so its lock state is put back.
    const wasLocked = lockedPaths.has(path);
    const res = await deserializeFile(path, parseRepoFile(path, f.content));
    if (wasLocked) lockedPaths.add(path); else lockedPaths.delete(path);
    if (res.locked) {
      throw new Error('That version is encrypted with a password this device does not have.');
    }
    if (res.data == null) return [];
    if (!Array.isArray(res.data)) {
      throw new Error(`${path} at that version isn't a list of records: it holds ${describeShape(res.data)}.`);
    }
    const fn = migrate[collection];
    return fn ? res.data.map(fn) : res.data;
  }

  // -> 'held', 'merge' (nothing to decide), or 'usual': a file that is
  // absent, locked, or not a list is left to the usual path (create it,
  // report it, or write over it).
  async function holdIfDifferent(path, collection) {
    let f;
    try {
      f = await client.getFile(path);
    } catch (e) {
      if (e instanceof NotFoundError) return 'usual';
      throw e;
    }
    const res = await deserializeFile(path, parseRepoFile(path, f.content));
    if (res.locked || !Array.isArray(res.data)) return 'usual';
    if (!holdFirstMerge(collection, cache.getData(path) ?? [], res.data)) return 'merge';
    const error = new ResolutionNeededError(collection);
    held.set(path, { collection, remote: res.data, sha: f.sha, error });
    setStatus('pending', error);
    emit({ type: 'needs-resolution', collection, path });
    return 'held';
  }

  // Held first writes, for the app to show: [{ collection, path, remote }].
  const pendingResolutions = () =>
    [...held].map(([path, h]) => ({ collection: h.collection, path, remote: h.remote }));

  // The app's decision for a held path: `records` become this device's copy,
  // checked against the sha the repo had when it was held. If they are the
  // repo's own records nothing is written; otherwise they are pushed (and a
  // repo that moved on meanwhile merges as any other conflict would).
  async function resolve(path, records) {
    const h = held.get(path);
    if (!h) return;
    held.delete(path);
    cache.setData(path, records);
    cache.setSha(path, h.sha);
    if (JSON.stringify(records) === JSON.stringify(h.remote)) cache.clearDirty(path);
    else cache.markDirty(path);
    emit({ type: 'changed', collection: h.collection });
    if (cache.isDirty(path)) await push(path, h.collection);
    else if (!held.size) setStatus(cache.getQueue().length ? 'pending' : 'ok');
  }

  // A push was refused because the repo's file moved on (another device or
  // tab). Combine the two by record id:
  //   - a record this device edited since its last push (cache.getDirtyIds)
  //     wins — except over a tombstone, as ever — and one it removed goes;
  //   - every other record is the repo's.
  // Every local record used to win, so a device holding a stale copy quietly
  // reverted whatever had been changed elsewhere since it last synced.
  // When the edited ids aren't known (seeded, moved, resolved, or queued by
  // an older version) or the repo has no such file, it falls back to that
  // union — nothing local is ever dropped on a guess.
  // Wherever a record is on both sides, the two are combined field by field
  // by their edit stamps (mergeFields), so in either case a field edited
  // later elsewhere is not reverted by this device's copy.
  async function mergeRemote(path, collection) {
    let remote = null;
    let sha = null;
    let remoteEnvelope = false;
    let remoteStale = false;
    try {
      const f = await client.getFile(path);
      const parsed = parseRepoFile(path, f.content);
      remoteEnvelope = isEnvelope(parsed);
      const res = await deserializeFile(path, parsed);
      // Locked remote = encrypted under a password we don't have; merging is
      // impossible and overwriting would destroy data. Stay dirty and queued.
      if (res.locked) throw new Error(`Cannot merge ${path}: encrypted with an unknown password`);
      remoteStale = !!res.stale;
      // A bare `null` (an older version wrote it for an unused collection)
      // counts as no file. Anything else that is not a list is NOT ours to
      // replace: this app's file names are generic and its folder is
      // configurable, so it may well be another tool's file. Refuse; the
      // edit stays queued and uploads once the file is moved or the folder
      // changed.
      if (res.data != null && !Array.isArray(res.data)) {
        const err = new Error(`${path} in the data repo isn't a list of records (it holds ${describeShape(res.data)}), so it won't be overwritten. `
          + 'Your library is safe on this device. Move or delete that file in the repo, or choose a folder that belongs only to this app.');
        err.name = 'ShapeError';
        throw err;
      }
      remote = res.data ?? null;
      sha = f.sha;
      badShape.delete(path);
    } catch (e) {
      if (!(e instanceof NotFoundError)) throw e;
      badShape.delete(path);
    }
    const local = cache.getData(path) ?? [];
    const edited = remote ? cache.getDirtyIds(path) : null;
    // Does the repo's file already look as this device would write it?
    const wantEnvelope = !!(password() && isEncryptedPath(path));
    const byId = new Map();
    for (const r of remote ?? []) byId.set(r.id, r);
    // A record with `deleted: true` is a tombstone; letting a live copy beat
    // it is how a deleted record came back (a stale device, or a delete
    // racing an edit). Ids are never reused, so a deletion is always final.
    // The one exception: a live record carrying `restoredAt` later than the
    // tombstone is an undone deletion (and a tombstone older than a restore
    // is stale). Anything else, the tombstone wins.
    // Two live copies of one id are combined field by field (mergeFields):
    // a field stamped later on one side is that side's, so an edit made
    // elsewhere survives this device's copy of the same record.
    const put = (r) => {
      const other = byId.get(r.id);
      if (other && other.deleted && !r.deleted && !(r.restoredAt > other.deletedAt)) return;
      if (other && !other.deleted && r.deleted && other.restoredAt > r.deletedAt) return;
      byId.set(r.id, other && !other.deleted && !r.deleted ? mergeFields(r, other) : r);
    };
    if (edited) {
      // An edited id that is no longer here is NOT removed from the repo: a
      // deliberate removal is a tombstone, which is a record and so arrives
      // through `mine`. A record merely missing locally means this device is
      // out of date, and the repo's copy must survive that.
      const mine = new Map(local.map((r) => [r.id, r]));
      for (const id of edited) if (mine.has(id)) put(mine.get(id));
    } else {
      for (const r of local) put(r);
    }
    const merged = [...byId.values()];
    const same = sameRecords(merged, local);
    // Only touch the app's copy when the repo brought something new.
    if (!same) cache.setData(path, merged);
    cache.setSha(path, sha);
    if (collection && !same) emit({ type: 'changed', collection });
    return {
      remote,
      merged,
      inSync: !!remote && remoteEnvelope === wantEnvelope && !remoteStale && sameRecords(remote, merged),
    };
  }

  // The same set of record ids, whatever their content and order.
  function sameIds(a, b) {
    if (a.length !== b.length) return false;
    const ids = new Set(a.map((r) => r?.id));
    return b.every((r) => ids.has(r?.id));
  }

  // Per-field edit times. A record may carry `_ts: { field: ms }`, written
  // by the app for the fields it changed (js/app/state.js stampChanges). Two
  // live copies of one id then combine field by field: whichever side stamped
  // a field later has it, so concurrent edits to different fields of one
  // record both survive, and a stale copy cannot revert a field that was
  // edited elsewhere. A field neither side stamped (anything last changed
  // before stamps existed) or stamped at the same time goes to `mine`, which
  // is exactly the whole-record rule this replaced — so nothing that merged
  // before merges differently now unless a stamp says it should.
  // -> `mine` itself when the result is the same as it.
  function mergeFields(mine, theirs) {
    const ms = stampsOf(mine);
    const ts = stampsOf(theirs);
    if (!ms && !ts) return mine;
    const out = {};
    const stamps = {};
    let theirsWon = false;
    for (const k of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
      if (k === STAMPS) continue;
      const a = ms?.[k] || 0;
      const b = ts?.[k] || 0;
      const from = b > a ? theirs : mine;
      if (from === theirs && JSON.stringify(theirs[k]) !== JSON.stringify(mine[k])) theirsWon = true;
      // A field absent on the winning side was removed there: it stays out.
      if (k in from) out[k] = from[k];
    }
    for (const k of new Set([...Object.keys(ms || {}), ...Object.keys(ts || {})])) {
      const t = Math.max(ms?.[k] || 0, ts?.[k] || 0);
      if (t > 0) stamps[k] = t;
    }
    if (!theirsWon && JSON.stringify(stamps) === JSON.stringify(ms || {})) return mine;
    if (Object.keys(stamps).length) out[STAMPS] = stamps;
    return out;
  }

  // The same records by id and content, whatever their order.
  function sameRecords(a, b) {
    if (a.length !== b.length) return false;
    const m = new Map(a.map((r) => [r?.id, JSON.stringify(r)]));
    return b.every((r) => m.get(r?.id) === JSON.stringify(r));
  }

  // Retry everything still dirty (called on 'online' and on a timer).
  async function flushQueue() {
    for (const path of cache.getQueue()) {
      const collection = Object.keys(files).find((k) => files[k] === path);
      await push(path, collection);
    }
  }

  // ---------- background refresh ----------

  // Collection files last seen in the repo holding something other than a
  // list, by path. Kept across refreshes: an unchanged sha is not re-read,
  // and the problem must not read as fixed just because nothing moved.
  const badShape = new Map();

  // The repo's current sha of each collection file, from one listing of its
  // folder: a few hundred bytes, against reading every file in full (over a
  // megabyte for a big library, on every open and every return to the app).
  // -> Map path -> sha, or null when the listing failed (read every file).
  // A file absent from a listing that has others is treated as absent.
  async function repoShas(paths) {
    const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
    const out = new Map();
    try {
      for (const dir of new Set(paths.map(dirOf))) {
        const list = await client.listDir(dir);
        // GitHub lists at most 1,000 entries: past that, absence proves nothing.
        // An empty answer is also how a missing folder reads (listDir turns
        // a 404 into []): then the files are read, as before.
        if (!list.length || list.length >= 1000) return null;
        for (const f of list) if (f?.path && f.sha) out.set(f.path, f.sha);
        for (const p of paths) if (dirOf(p) === dir && !out.has(p)) out.set(p, null);
      }
    } catch {
      return null;
    }
    return out;
  }

  async function refresh() {
    if (!canSync() || !navigator.onLine) return;
    try {
      const shas = await repoShas(Object.values(files).filter((p) => !cache.isDirty(p)));
      for (const [collection, path] of Object.entries(files)) {
        if (cache.isDirty(path)) continue; // don't clobber unpushed local edits
        // Unchanged since this device last read or wrote it: nothing to fetch.
        // Not in the folder at all: the same as a read that finds no file.
        const known = cache.getSha(path);
        if (shas?.get(path) === null) { badShape.delete(path); continue; }
        if (known && shas?.get(path) === known) continue;
        try {
          const { content, sha } = await client.getFile(path);
          if (cache.isDirty(path)) continue; // saved while the read was out: same rule
          if (sha !== cache.getSha(path)) {
            const res = await deserializeFile(path, parseRepoFile(path, content));
            // Decrypting awaits too.
            if (cache.isDirty(path)) continue;
            if (res.locked) {
              // Keep the old cache and old sha so we retry once unlocked.
              emit({ type: 'sync-status', status, error: lastError });
              continue;
            }
            if (!Array.isArray(res.data)) {
              // Present but holding no list (a `null`, say). Treated like an
              // absent file — local records are NOT replaced with nothing —
              // except that the file does exist, so its sha is kept for the
              // next write to be checked against, and anything held locally
              // is queued to be written over it.
              cache.setSha(path, sha);
              const local = cache.getData(path);
              if (Array.isArray(local) && local.length) cache.markDirty(path);
              // Anything but a `null` is reported: a device with nothing of
              // its own to push (a new one) would otherwise just show an
              // empty library with sync saying all is well.
              if (res.data != null) {
                const err = new Error(`${path} in the data repo isn't a list of records (it holds ${describeShape(res.data)}), so nothing was read from it.`);
                err.name = 'ShapeError';
                badShape.set(path, err);
              } else badShape.delete(path);
              continue;
            }
            badShape.delete(path);
            cache.setData(path, res.data);
            cache.setSha(path, sha);
            emit({ type: 'changed', collection });
          }
        } catch (e) {
          if (!(e instanceof NotFoundError)) throw e; // absent file = empty collection
          badShape.delete(path);
        }
      }
      await onRefresh();
      if (badShape.size) setStatus('error', badShape.values().next().value);
      else if (!cache.getQueue().length) setStatus('ok');
    } catch (e) {
      if (e instanceof AuthError) setStatus('error', e);
      // A file that arrives but will not parse is not a flaky network: a
      // hand-damaged file fails like that. Retrying cannot fix either, so it is reported
      // rather than swallowed — otherwise sync just quietly stops working.
      else if (e instanceof SyntaxError) setStatus('error', e);
      // other failures (offline, a blip): keep whatever we had cached
    }
  }

  // ---------- raw file access (for app-owned paths outside `files`) ----------

  const readFile = (path) => cache.getData(path);

  // Write an app-owned path through the same cache/queue/encryption path as a
  // collection. Used for sharded data (one file per month, say) that doesn't
  // fit the collection model.
  async function writeFile(path, data) {
    cache.setData(path, data);
    cache.markDirty(path);
    await push(path, null);
  }

  // Pull every file in a repo directory into the cache. Returns the paths seen
  // and whether anything changed. Locally-dirty paths are skipped so an
  // unpushed local write isn't clobbered by the remote.
  async function refreshDir(dir, match = () => true) {
    const paths = [];
    let changed = false;
    for (const entry of await client.listDir(dir)) {
      if (!match(entry.name)) continue;
      paths.push(entry.path);
      if (cache.isDirty(entry.path) || entry.sha === cache.getSha(entry.path)) continue;
      const { content, sha } = await client.getFile(entry.path);
      const res = await deserializeFile(entry.path, parseRepoFile(entry.path, content));
      if (cache.isDirty(entry.path)) continue; // written here while the read was out
      if (res.locked) {
        emit({ type: 'sync-status', status, error: lastError });
        continue;
      }
      cache.setData(entry.path, res.data);
      cache.setSha(entry.path, sha);
      changed = true;
    }
    return { paths, changed };
  }

  // ---------- migrations and seeding ----------

  // Re-upload cached collections to the data repo. `collections` defaults to
  // the encryptable ones, which is what enabling/disabling a password needs;
  // pass all of `files` to seed a freshly-created repo from this browser.
  // Each goes through push(), so the repo's file is read and merged first and
  // a file already in the wanted form (encrypted or not, same records) is not
  // sent. A path that was not dirty is marked as having no edits here: this
  // device's copy then cannot revert what the repo has, and a page holding
  // an old copy simply takes the repo's. A path already dirty keeps its
  // tracked edits (or, untracked, the merge keeps every local record).
  // extraPaths() are rewritten too; when one of them is Actions-owned these
  // migration writes are the documented exception, and a conflict is ignored
  // because the workflow will reconverge on its next run.
  async function rewriteEncryptedFiles(collections = encrypted) {
    if (!canSync()) return; // local mode, or no repo configured yet
    for (const collection of collections) {
      const path = files[collection];
      if (!cache.isDirty(path)) {
        cache.markDirty(path);
        cache.setDirtyIds(path, []);
      }
      await push(path, collection);
    }
    for (const path of extraPaths()) {
      const data = cache.getData(path);
      if (!Array.isArray(data)) continue; // never had it decrypted — skip
      const content = await serializeFile(path, data);
      try {
        const sha = await client.putFile(path, content, cache.getSha(path), `Update ${path}`);
        cache.setSha(path, sha);
      } catch (e) {
        if (!(e instanceof ConflictError)) throw e;
      }
    }
  }

  // Seed a newly configured data repo with everything this browser holds.
  // Shas are cleared first so each file is created rather than sha-checked
  // against a different repo's history.
  async function pushAllData() {
    if (!canSync()) throw new Error('Set a data repository and a token first');
    for (const path of Object.values(files)) cache.setSha(path, null);
    for (const path of extraPaths()) cache.setSha(path, null);
    await rewriteEncryptedFiles(Object.keys(files));
  }

  // ---------- disconnecting ----------

  // Forget this device's connection: token, data repo, password, and every
  // cached file, sha and queued write, so nothing can reach GitHub again
  // until it is set up afresh. The app's own storage is not ghsync's and is
  // left alone. After this get() returns [] for every collection — that
  // means "nothing cached", not "empty library", and the app must not apply
  // it as data.
  function disconnect() {
    tokens.set('');
    setDataRepo(null);
    setPassword('');
    retired.length = 0;
    lockedPaths.clear();
    held.clear();
    cache.clearAll();
    setStatus('local');
  }

  // ---------- lifecycle ----------

  function init() {
    window.addEventListener('online', () => flushQueue());
    // Cross-tab: another tab wrote localStorage — re-render rather than merge later.
    window.addEventListener('storage', (e) => {
      if (e.key?.startsWith(cache.dataPrefix)) emit({ type: 'changed', collection: 'external' });
    });
    if (retryMs) {
      setInterval(() => {
        if (cache.getQueue().length) flushQueue();
      }, retryMs);
    }
    setStatus(canSync() ? (cache.getQueue().length ? 'pending' : 'ok') : 'local');
    // Fire-and-forget background load. The queue is retried straight after it,
    // not left for the 30s timer: refresh() skips dirty paths, so it is also
    // what learns their shas, and writes that were waiting on one can go now.
    refresh().then(() => { if (cache.getQueue().length) return flushQueue(); }).catch(() => {});
  }

  return {
    // configuration
    getDataRepo, setDataRepo, hasDataRepo,
    getToken: tokens.get, setToken: tokens.set, hasToken: tokens.has,
    setPassword, encryption,
    // data
    get, save, upsert, remove,
    // status and events
    onChange, emit, syncStatus, refreshStatus, canSync,
    // sync
    refresh, flushQueue, rewriteEncryptedFiles, pushAllData, init, disconnect,
    pendingResolutions, resolve,
    // history
    pushLog, clearPushLog, history, readVersion,
    // escape hatches for app-owned paths
    client, cache, readFile, writeFile, refreshDir, push,
    serializeFile, deserializeFile, isEncryptedPath,
    files,
  };
}
