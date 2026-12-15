// Reading a data file over 1 MB with the browser's HTTP cache ON, as a real
// device has it. GitHub serves a file's metadata and its raw bytes at the same
// URL with the same ETag (the blob sha). With reads set to revalidate
// ('no-cache'), the raw read went out carrying the metadata's ETag, got a 304,
// and the browser handed back the cached metadata JSON as the file — which
// read as "books.json isn't a list of records" on a new computer whose
// library is over 1 MB. Every other suite fakes GitHub with request routing,
// and routing turns the HTTP cache off, so this one runs its own server.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { launch, REPO, reporter } = require('../lib');
const { check, finish, crash } = reporter();
const J = JSON.stringify;

const many = Array.from({ length: 1100 }, (_, i) => ({ id: 1700000000000 + i, title: `Book ${i} Café`, notes: 'x'.repeat(900) }));
const files = {
  'mediaLibrarySaveData/books.json': { sha: 'blob1', text: J(many, null, 2) },
  // Cut off mid-record, as a damaged file would be.
  'cut/books.json': { sha: 'blob2', text: J(many.slice(0, 3), null, 2).slice(0, 150) },
};
let lie = false;       // when set, raw reads return fewer bytes than the file has
const seen = [];

function serve() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://x');
      const m = url.pathname.match(/^\/api\/repos\/me\/data\/contents\/(.+)$/);
      if (m) {
        const f = files[decodeURIComponent(m[1])];
        const raw = /raw/.test(req.headers.accept || '');
        seen.push({ raw, inm: req.headers['if-none-match'] || null });
        if (!f) { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{"message":"Not Found"}'); }
        const headers = { ETag: `"${f.sha}"`, 'Cache-Control': 'private, max-age=60', Vary: 'Accept, Authorization' };
        if (req.headers['if-none-match'] === `"${f.sha}"`) { res.writeHead(304, headers); return res.end(); }
        const size = Buffer.byteLength(f.text);
        if (raw) {
          res.writeHead(200, { ...headers, 'content-type': 'application/vnd.github.raw+json' });
          return res.end(lie ? f.text.slice(0, 1000) : f.text);
        }
        const big = size > 1024 * 1024;
        res.writeHead(200, { ...headers, 'content-type': 'application/json' });
        return res.end(J({ sha: f.sha, size, encoding: big ? 'none' : 'base64', content: big ? '' : Buffer.from(f.text).toString('base64') }));
      }
      if (url.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<!doctype html><title>t</title>'); }
      const file = path.join(REPO, url.pathname);
      if (!file.startsWith(path.join(REPO, 'ghsync')) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': 'text/javascript' });
      res.end(fs.readFileSync(file));
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

(async () => {
  const server = await serve();
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await launch();
  const ctx = await browser.newContext({ httpCache: true });
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(origin + '/');
  await page.evaluate(async api => {
    const { makeClient } = await import('/ghsync/github-api.js');
    window.client = makeClient({ owner: 'me', repo: 'data', branch: 'main' }, { get: () => 'tok' }, api);
    window.store = await import('/ghsync/store.js');
  }, origin + '/api');

  const readCount = () => page.evaluate(async p => {
    try { return JSON.parse((await client.getFile(p)).content).length ?? 'not a list'; } catch (e) { return e.message; }
  }, 'mediaLibrarySaveData/books.json');

  check('a file over 1 MB reads as its 1100 records', await readCount() === 1100, String(await readCount()));
  check('read again (the HTTP cache now holds an entry for that URL), it is still the records',
    await readCount() === 1100, String(await readCount()));
  const ref = await page.evaluate(async () => {
    try { return JSON.parse((await client.getFile('mediaLibrarySaveData/books.json', 'abc123')).content).length; } catch (e) { return e.message; }
  });
  check('and so is a read at a commit (History & restore)', ref === 1100, String(ref));
  check('no read is sent as a revalidation against a cached entry', seen.every(s => !s.inm), J(seen.filter(s => s.inm).slice(0, 3)));

  lie = true;
  const short = await readCount();
  check('a raw read shorter than the file is an error, never taken for the file',
    typeof short === 'string' && /returned \d+ bytes .* but the file is \d+ bytes/.test(short), String(short));
  lie = false;

  const cut = await page.evaluate(async () => {
    const f = await client.getFile('cut/books.json');
    try { store.parseRepoFile('cut/books.json', f.content); return 'parsed'; } catch (e) { return `${e.name}: ${e.message}`; }
  });
  check('a file that is cut off says so, and how far it got',
    /^SyntaxError: cut\/books.json in the data repo looks cut off: it ends mid-record after \d+ bytes/.test(cut), cut);

  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close(); server.close();
  process.exit(finish() ? 1 : 0);
})().catch(crash);
