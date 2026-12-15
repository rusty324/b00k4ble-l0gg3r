#!/usr/bin/env node
// Runs every suite in tests/suites against a static server it starts itself.
//   node tests/run.js                 all suites, Chromium
//   BROWSER=webkit node tests/run.js  all suites, WebKit (Safari's engine)
//   node tests/run.js dup sync        only suites whose name contains a word
//   JOBS=1 node tests/run.js          one suite at a time (default: two per CPU, up to 8)
//   SHARD=1/2 node tests/run.js       only the first of two halves (CI runs each half on its own runner)
//
// Suites run in parallel, each in its own process with its own browser, so a
// crash in one cannot take the others down. The biggest files start first,
// since they take longest, and results print in name order once all are done.
//
// Most of a suite's time is spent waiting (page loads, fixed pauses for the
// app's debounced saves), not computing: with one suite per CPU the CPUs sit
// about three-quarters idle. Two per CPU roughly halves the run.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.md': 'text/plain' };

function serve() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const file = path.join(REPO, rel === '/' ? 'index.html' : rel);
      if (!file.startsWith(REPO) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404); return res.end();
      }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function run(file, env) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [file], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    child.on('close', code => resolve({ code, out }));
  });
}

(async () => {
  const filters = process.argv.slice(2);
  const suites = fs.readdirSync(path.join(__dirname, 'suites'))
    .filter(f => f.endsWith('.test.js'))
    .filter(f => !filters.length || filters.some(w => f.includes(w)))
    .sort();
  // SHARD=k/n keeps the k-th of n groups. Suites are dealt biggest first to
  // whichever group is lightest so far (by file size, the same rough measure
  // of run time as the queue below), so the groups take about as long.
  const shard = (process.env.SHARD || '').match(/^(\d+)\/(\d+)$/);
  if (shard) {
    const [k, n] = [Number(shard[1]), Number(shard[2])];
    if (!(k >= 1 && k <= n)) throw new Error(`SHARD=${process.env.SHARD}: want k/n with 1 <= k <= n`);
    const size = f => fs.statSync(path.join(__dirname, 'suites', f)).size;
    const groups = Array.from({ length: n }, () => ({ load: 0, files: new Set() }));
    for (const f of [...suites].sort((a, b) => size(b) - size(a) || a.localeCompare(b))) {
      const g = groups.reduce((m, x) => (x.load < m.load ? x : m));
      g.load += size(f); g.files.add(f);
    }
    suites.splice(0, suites.length, ...suites.filter(f => groups[k - 1].files.has(f)));
  } else if (process.env.SHARD) throw new Error(`SHARD=${process.env.SHARD}: want k/n, like 1/2`);
  const server = await serve();
  const env = { ...process.env, BASE_URL: `http://127.0.0.1:${server.address().port}` };
  const browser = process.env.BROWSER || 'chromium';
  console.log(`Running ${suites.length} suite(s) in ${browser}${shard ? `, shard ${shard[0]}` : ''}\n`);

  const jobs = Math.max(1, Number(process.env.JOBS) || Math.min(8, 2 * require('os').cpus().length));
  const queue = [...suites].sort((a, b) =>
    fs.statSync(path.join(__dirname, 'suites', b)).size - fs.statSync(path.join(__dirname, 'suites', a)).size);
  const results = new Map();
  const started = Date.now();
  await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, async () => {
    for (let s; (s = queue.shift());) {
      const t = Date.now();
      const r = await run(path.join(__dirname, 'suites', s), env);
      results.set(s, { ...r, secs: (Date.now() - t) / 1000 });
    }
  }));

  let failed = 0;
  for (const s of suites) {
    const { code, out, secs } = results.get(s);
    const summary = (out.match(/(\d+)\/(\d+) checks passed/) || [])[0] || 'no summary';
    const ok = code === 0;
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${s.padEnd(30)} ${summary}  (${secs.toFixed(1)}s)`);
    if (!ok) {
      failed++;
      // Only what went wrong, not every passing line.
      console.log(out.split('\n').filter(l => /^FAIL|SUITE ERROR|^\s+at /.test(l)).slice(0, 25).map(l => '      ' + l).join('\n'));
    }
  }
  console.log(`\n${jobs} at a time, ${((Date.now() - started) / 1000).toFixed(0)}s in all`);
  server.close();
  console.log(`\n${suites.length - failed}/${suites.length} suites passed in ${browser}${shard ? `, shard ${shard[0]}` : ''}`);
  process.exit(failed ? 1 : 0);
})();
