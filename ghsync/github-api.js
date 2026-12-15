// Thin GitHub Contents API client. Auth is a fine-grained PAT scoped to a
// single private data repo, kept in localStorage and never rendered back into
// the DOM. The repo it targets is configured at runtime, so a user can point
// the app at their own repo without a redeploy.

const API = 'https://api.github.com';

export class NotConfiguredError extends Error {
  constructor() {
    super('No data repository configured — set one in Settings');
    this.name = 'NotConfiguredError';
  }
}

export class ConflictError extends Error {
  constructor(path) {
    super(`Conflict writing ${path}`);
    this.name = 'ConflictError';
    this.path = path;
  }
}
export class AuthError extends Error {
  constructor(msg) {
    super(msg);
    this.name = 'AuthError';
  }
}
export class NotFoundError extends Error {
  constructor(path) {
    super(`Not found: ${path}`);
    this.name = 'NotFoundError';
    this.path = path;
  }
}

// The PAT lives under a per-app key so two ghsync apps on the same origin
// keep separate tokens (they usually have separate data repos).
export function createTokenStore(tokenKey) {
  return {
    get: () => localStorage.getItem(tokenKey) || '',
    set(t) {
      if (t) localStorage.setItem(tokenKey, t.trim());
      else localStorage.removeItem(tokenKey);
    },
    has() {
      return !!(localStorage.getItem(tokenKey) || '');
    },
  };
}

// GitHub says why in the body of every error ("Bad credentials", "API rate
// limit exceeded", "Branch main not found"). It is read so the message can
// repeat it: a bare status code left a user staring at "pending sync" with
// nothing to act on. Best-effort — an unreadable body just means no detail.
async function check(res, path) {
  if (res.ok) return res;
  let detail = '';
  try { detail = String((await res.clone().json()).message || ''); } catch { /* no body */ }
  const why = detail ? `: ${detail}` : '';
  if (res.status === 401 || res.status === 403) throw new AuthError(`GitHub auth failed (${res.status})${why}`);
  if (res.status === 404) throw new NotFoundError(path);
  if (res.status === 409) throw new ConflictError(path);
  // A 422 is a conflict only when it is about the sha ("sha wasn't supplied"):
  // that is what a stale or missing sha looks like, and what merging fixes.
  // Any other 422 (a branch that does not exist, content GitHub will not take)
  // cannot be cured by merging and re-sending, so it is reported as itself
  // rather than retried three times as a "conflict" and given up on.
  if (res.status === 422) {
    if (!detail || /sha/i.test(detail)) throw new ConflictError(path);
    throw new Error(`GitHub rejected the write to ${path} (422)${why}`);
  }
  throw new Error(`GitHub API ${res.status} for ${path}${why}`);
}

// UTF-8-safe base64 helpers (btoa alone breaks on non-ASCII text).
//
// Chunked, never `String.fromCharCode(...bytes)`: that spreads every byte of
// the file into one call's argument list, and JavaScriptCore (Safari, and so
// every iOS browser) caps a call at 65,536 arguments. Any data file past
// ~64 KB threw "Maximum call stack size exceeded", which left the upload
// queued and failing identically on every retry. V8 fails the same way at a
// few hundred KB. 0x8000 bytes per call stays well inside both limits, and
// the output is byte-for-byte what the one-shot version produced.
function bytesToBinary(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return bin;
}
function b64encode(str) {
  return btoa(bytesToBinary(new TextEncoder().encode(str)));
}
function b64decode(b64) {
  const bin = atob(b64.replace(/\n/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

// repoCfgOrGetter: either a {owner, repo, branch} object or a function
// returning one. The getter form lets Settings retarget the data repo
// without a reload, since every call re-reads the current config.
// tokens: a token store from createTokenStore().
// api: the API root; only tests point it elsewhere (a real HTTP server, since
// Playwright's request routing turns the browser's HTTP cache off).
export function makeClient(repoCfgOrGetter, tokens, api = API) {
  const headers = () => ({
    Authorization: `Bearer ${tokens.get()}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  });
  const raw = () => (typeof repoCfgOrGetter === 'function' ? repoCfgOrGetter() : repoCfgOrGetter);
  const cfg = () => {
    const c = raw();
    if (!c?.owner || !c?.repo) throw new NotConfiguredError();
    return { branch: 'main', ...c };
  };
  const base = () => `${api}/repos/${cfg().owner}/${cfg().repo}/contents`;

  // Reads never touch the browser's HTTP cache. A stale 200 would pair an old
  // sha with old content, and the next PUT would be checked against the wrong
  // blob. And 'no-cache' (revalidate) was not enough: GitHub gives a file's
  // metadata and its raw bytes the same URL and the same ETag (the blob sha),
  // so the raw read of a file over 1 MB went out with the metadata's ETag,
  // got a 304, and was handed the cached metadata JSON as the file. That read
  // as "books.json isn't a list of records" on a device with a large library.
  const READ = { cache: 'no-store' };
  // ref: a branch or commit sha; the configured branch when omitted.
  const refOf = (ref) => encodeURIComponent(ref || cfg().branch);
  const readMeta = async (path, ref) => {
    const res = await fetch(`${base()}/${path}?ref=${refOf(ref)}`, { headers: headers(), ...READ });
    await check(res, path);
    return res.json();
  };
  // An empty file legitimately has empty content (size 0); anything else
  // with no inline content is the over-1-MB case.
  const hasInlineContent = (meta) => meta.encoding !== 'none' && (!!meta.content || !meta.size);
  async function readRaw(path, meta, ref) {
    const res = await fetch(`${base()}/${path}?ref=${refOf(ref)}`, {
      headers: { ...headers(), Accept: 'application/vnd.github.raw+json' },
      ...READ,
    });
    await check(res, path);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (meta.size > 0 && bytes.length === 0) {
      throw new Error(`GitHub returned no content for ${path} (${meta.size} bytes expected)`);
    }
    // The metadata says how big the file is: a read that is not that size is
    // cut off or is something else (the cached-metadata case above), and must
    // never be taken for the file.
    if (typeof meta.size === 'number' && bytes.length !== meta.size) {
      throw new Error(`GitHub returned ${bytes.length} bytes for ${path}, but the file is ${meta.size} bytes. Nothing was changed; try again.`);
    }
    return bytes;
  }

  return {
    isConfigured() {
      try {
        cfg();
        return true;
      } catch {
        return false;
      }
    },
    target() {
      const c = raw();
      return c?.owner && c?.repo ? { branch: 'main', ...c } : null;
    },
    // -> { content: string, sha } ; throws NotFoundError if absent
    //
    // The default media type inlines content only up to 1 MB. Past that the
    // response is metadata with `content: ""` and `encoding: "none"` — which
    // used to decode to an empty string and die in JSON.parse. The sha is
    // still correct in that response, so it is kept, and the body is fetched
    // again as raw (good to 100 MB). A file that claims a size but yields no
    // bytes is an error, never an empty file: an empty read must not look
    // like an empty library to the code that decides what to push.
    //
    // ref: read the file as it was at that commit (history / restore).
    async getFile(path, ref) {
      const meta = await readMeta(path, ref);
      if (hasInlineContent(meta)) return { content: b64decode(meta.content), sha: meta.sha };
      const bytes = await readRaw(path, meta, ref);
      return { content: new TextDecoder().decode(bytes), sha: meta.sha };
    },

    // sha: pass null on create. -> new sha. Throws ConflictError on sha mismatch.
    async putFile(path, content, sha, message) {
      const body = {
        message,
        content: b64encode(content),
        branch: cfg().branch,
      };
      if (sha) body.sha = sha;
      const res = await fetch(`${base()}/${path}`, {
        method: 'PUT',
        headers: { ...headers(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      await check(res, path);
      const json = await res.json();
      return json.content.sha;
    },

    // Binary files (images). -> { bytes: Uint8Array, sha } ; throws NotFoundError.
    // Inlined as base64 up to 1 MB; larger files fall back to a raw read.
    async getBytes(path) {
      const meta = await readMeta(path);
      if (hasInlineContent(meta)) {
        const bin = atob(String(meta.content).replace(/\n/g, ''));
        return { bytes: Uint8Array.from(bin, (c) => c.charCodeAt(0)), sha: meta.sha };
      }
      return { bytes: await readRaw(path, meta), sha: meta.sha };
    },

    // sha: null on create. -> new sha.
    async putBytes(path, bytes, sha, message) {
      const body = { message, content: btoa(bytesToBinary(bytes)), branch: cfg().branch };
      if (sha) body.sha = sha;
      const res = await fetch(`${base()}/${path}`, {
        method: 'PUT',
        headers: { ...headers(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      await check(res, path);
      return (await res.json()).content.sha;
    },

    // -> [{ name, path, sha }] ; [] if the directory doesn't exist yet
    async listDir(path) {
      const res = await fetch(`${path ? `${base()}/${path}` : base()}?ref=${refOf()}`, { headers: headers(), ...READ });
      if (res.status === 404) return [];
      await check(res, path);
      const json = await res.json();
      return Array.isArray(json) ? json.map(({ name, path: p, sha }) => ({ name, path: p, sha })) : [];
    },

    // The commits on the configured branch that touched `path`, newest first.
    // -> [{ sha, date, message }] ; [] when the file has no history yet.
    async listCommits(path, perPage = 30) {
      const q = `path=${encodeURIComponent(path)}&sha=${refOf()}&per_page=${perPage}`;
      const res = await fetch(`${api}/repos/${cfg().owner}/${cfg().repo}/commits?${q}`, { headers: headers(), ...READ });
      if (res.status === 404) return [];
      await check(res, path);
      const json = await res.json();
      return (Array.isArray(json) ? json : []).map((c) => ({
        sha: c.sha,
        date: c.commit?.committer?.date || c.commit?.author?.date || null,
        message: c.commit?.message || '',
      }));
    },

    // Run a workflow in the data repo via workflow_dispatch. Only needed by
    // apps whose data repo has Actions; the PAT then also needs Actions:write.
    async dispatchWorkflow(workflowFile) {
      const res = await fetch(
        `${api}/repos/${cfg().owner}/${cfg().repo}/actions/workflows/${workflowFile}/dispatches`,
        {
          method: 'POST',
          headers: { ...headers(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ ref: cfg().branch }),
        },
      );
      await check(res, workflowFile);
    },

    // Cheap validity probe for the settings panel.
    async validate() {
      const res = await fetch(`${api}/repos/${cfg().owner}/${cfg().repo}`, { headers: headers() });
      await check(res, 'repo');
      return true;
    },
  };
}
