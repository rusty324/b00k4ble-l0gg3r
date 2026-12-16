// year-fill.js — "Fill missing first-published years": ask Open Library for
// the first-published year of every book whose year is blank, once, in the
// background of an open tab.
//
// What it asks, per book (the same rule as a single lookup, scan-core.js
// olFirstPublishYear): by each ISBN on its copies, the work's
// first_publish_year; failing that, by title and author. An ISBN whose work
// has no year falls back to that edition's own publish date, and those books
// are listed so the year can be checked. A title search is taken only when an
// exact title by the same author answers, and all such answers agree within
// YEAR_FILL_SPREAD years (Open Library often holds one book as several
// works); otherwise the book is listed for review, with the years found as
// buttons, rather than given a year that might be wrong. Every listed book,
// filled ones included, has a year field to type or correct the year in place.
//
// Gentle on Open Library: one request at a time, at most one a second (its
// stated anonymous limit), and a 429, 5xx or network failure waits and
// retries with a growing pause (Retry-After when given). Several books in a
// row failing that way stops the run; a later run carries on.
//
// Resumable: every answer is kept in localStorage as it arrives, so a closed
// tab or a stop loses nothing, and the next run asks only about books it has
// no answer for. The years are written all at once — one save, one sync push —
// when the run ends or is stopped, and only to books whose year is still
// blank: a year typed meanwhile wins. The bulk write does not count as an
// edit for "Recently updated" (state.js saveQuietly).

const YEAR_FILL_KEY = 'yearFillRun';
const YEAR_FILL_SPREAD = 2;           // years apart that still count as one book's answers
const YEAR_FILL_FAIL_STOP = 3;        // books in a row that could not be asked before stopping
const YEAR_FILL_BACKOFF = [5000, 15000, 30000, 60000];
// Tests shorten the pacing (window.YEAR_FILL_GAP_MS / YEAR_FILL_BACKOFF_MS).
const yearFillGap = () => (Number.isFinite(window.YEAR_FILL_GAP_MS) ? window.YEAR_FILL_GAP_MS : 1000);
const yearFillBackoff = i => (Number.isFinite(window.YEAR_FILL_BACKOFF_MS) ? window.YEAR_FILL_BACKOFF_MS : YEAR_FILL_BACKOFF[i]);

const YEAR_FILL_GROUPS = {
  edition:   { label: 'Filled from an edition date (may be a later printing — worth a look)' },
  ambiguous: { label: 'Several possible years — pick one, or leave it' },
  notfound:  { label: 'Not found on Open Library' },
  noinfo:    { label: 'No ISBN or author to match on' },
  error:     { label: "Open Library didn't answer — a later run tries again" },
  filled:    { label: 'Filled from Open Library' },
};
// The report's groups, by the answer each holds ("filled": years written by a
// run, listed so a wrong one can be corrected). A book given its year here —
// typed or picked — or anywhere else is settled (yearFillSettled): it leaves
// the report the next time the report is drawn (reopened, Continue, a run's
// end), and from its counts.
const yearFillGroupOf = r => (r === 'found' || r === 'picked' ? 'filled' : r);

// The run's record, kept across reloads:
//   { status: 'running'|'stopped'|'done', results: { id: { r, y?, opts? } },
//     applied: n, startedAt }
// r is found | edition | ambiguous | notfound | noinfo | error.
function readYearFill() {
  try { const s = JSON.parse(localStorage.getItem(YEAR_FILL_KEY)); return s && s.results ? s : null; } catch { return null; }
}
function writeYearFill(s) {
  try { localStorage.setItem(YEAR_FILL_KEY, JSON.stringify(s)); } catch { /* quota: a reload loses this run's answers, nothing else */ }
}

let _yearFill = null;   // live run: { stop, running, done, total, waiting }

const yearBlank = b => !String(b.year == null ? '' : b.year).trim();

// Books still to ask about: blank year, and no answer yet (a failed ask is asked again).
function yearFillJobs(state) {
  const res = (state && state.results) || {};
  return books.filter(b => yearBlank(b) && (!res[b.id] || res[b.id].r === 'error'));
}

// ── Asking Open Library ───────────────────────────────────────────────
let _yearFillLast = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));

// One paced, retried GET. -> parsed JSON, null for a 404, or throws
// { retry: true } when Open Library would not answer after every retry.
async function yearFillGet(url) {
  for (let attempt = 0; ; attempt++) {
    const wait = _yearFillLast + yearFillGap() - Date.now();
    if (wait > 0) await sleep(wait);
    _yearFillLast = Date.now();
    let res = null;
    try { res = await fetchWithTimeout(url, 15000); } catch { res = null; }
    if (res && res.ok) { try { return await res.json(); } catch { return null; } }
    if (res && res.status === 404) return null;
    // 429, a server error, or no answer: back off, then try again.
    if (attempt >= YEAR_FILL_BACKOFF.length || (_yearFill && _yearFill.stop)) throw { retry: true };
    const after = res && Number(res.headers.get('retry-after'));
    const pause = Math.max(yearFillBackoff(attempt), Number.isFinite(after) && after > 0 && !Number.isFinite(window.YEAR_FILL_BACKOFF_MS) ? after * 1000 : 0);
    if (_yearFill) { _yearFill.waiting = Math.round(pause / 1000); paintYearFill(); }
    await sleep(pause);
    if (_yearFill) { _yearFill.waiting = 0; paintYearFill(); }
  }
}

const yfNorm = t => String(t || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const yfNoArticle = t => t.replace(/^(the|a|an) /, '');

// The first author's surname: the last word of "Frank Herbert", the first of "Herbert, Frank".
function yfSurname(author) {
  const first = String(author || '').split(/\s*(?:;|&|\band\b|\bwith\b)\s*/i)[0].trim();
  const parts = first.split(',').map(s => s.trim()).filter(Boolean);
  if (!parts.length) return '';
  // One word before a comma is a surname ("Tolkien, J.R.R."); a full name
  // before it is the first of several authors ("Frank Herbert, Brian Herbert").
  const surnameFirst = parts.length > 1 && !/\s/.test(parts[0]);
  const words = yfNorm(parts[0]).split(' ').filter(w => w.length > 1 && !/^(jr|sr|ii|iii|iv)$/.test(w));
  if (!words.length) return '';
  return surnameFirst ? words[0] : words[words.length - 1];
}

// The title (and title + subtitle, and the part before a baked-in colon) a hit may match.
function yfTitleKeys(b) {
  const keys = new Set();
  const add = t => { const n = yfNoArticle(yfNorm(t)); if (n) keys.add(n); };
  add(b.title);
  if (b.subtitle) add(`${b.title}: ${b.subtitle}`);
  const colon = String(b.title || '').split(/:\s/)[0];
  if (colon !== b.title) add(colon);
  return keys;
}

// -> { r, y?, opts? } for one book.
async function yearFillAsk(b) {
  const isbns = [...new Set((b.copies || []).map(c => cleanIsbn(c.isbn)).filter(i => i.length === 10 || i.length === 13))].slice(0, 3);
  for (const isbn of isbns) {
    const j = await yearFillGet(`${OPENLIBRARY_SEARCH_URL}?${new URLSearchParams({ q: `isbn:${isbn}`, fields: 'title,first_publish_year', limit: '3' })}`);
    const d = ((j && j.docs) || []).find(x => x && yearFromDate(x.first_publish_year));
    if (d) return { r: 'found', y: yearFromDate(d.first_publish_year) };
  }
  // No work year by ISBN: the edition's own date, as a single lookup does.
  for (const isbn of isbns) {
    const ed = await yearFillGet(`https://openlibrary.org/isbn/${isbn}.json`);
    const y = ed && yearFromDate(ed.publish_date);
    if (y) return { r: 'edition', y };
  }
  const surname = yfSurname(b.author);
  if (!surname || !String(b.title || '').trim()) return { r: isbns.length ? 'notfound' : 'noinfo' };
  const keys = yfTitleKeys(b);
  const title = String(b.title).split(/:\s/)[0];
  const j = await yearFillGet(`${OPENLIBRARY_SEARCH_URL}?${new URLSearchParams({
    title, author: String(b.author).split(/[,;&]/)[0].trim(), fields: 'key,title,subtitle,author_name,first_publish_year', limit: '10',
  })}`);
  const hits = ((j && j.docs) || []).filter(d => {
    if (!d || !yearFromDate(d.first_publish_year)) return false;
    const t = yfNoArticle(yfNorm(d.title)), ts = d.subtitle ? yfNoArticle(yfNorm(`${d.title}: ${d.subtitle}`)) : '';
    if (!keys.has(t) && !(ts && keys.has(ts))) return false;
    return (d.author_name || []).some(a => yfNorm(a).split(' ').includes(surname));
  });
  if (!hits.length) return { r: 'notfound' };
  const years = [...new Set(hits.map(d => +yearFromDate(d.first_publish_year)))].sort((a, b) => a - b);
  if (years[years.length - 1] - years[0] <= YEAR_FILL_SPREAD) return { r: 'found', y: String(years[0]) };
  return { r: 'ambiguous', opts: years.slice(0, 4).map(String) };
}

// ── Running ───────────────────────────────────────────────────────────
async function startYearFill() {
  if (_yearFill && _yearFill.running) return;
  let state = readYearFill();
  if (!state || state.status === 'done') state = { status: 'running', results: {}, applied: 0, startedAt: Date.now() };
  state.status = 'running';
  writeYearFill(state);
  const jobs = yearFillJobs(state);
  const run = _yearFill = { stop: false, running: true, done: 0, total: jobs.length, waiting: 0, failRun: 0, halted: '' };
  paintYearFill();
  for (const b of jobs) {
    if (run.stop) break;
    let res;
    try { res = await yearFillAsk(b); run.failRun = 0; }
    catch (e) { if (!(e && e.retry)) console.error('[year-fill]', e); res = { r: 'error' }; run.failRun++; }
    state.results[b.id] = res;
    writeYearFill(state);
    run.done++;
    paintYearFill();
    if (run.failRun >= YEAR_FILL_FAIL_STOP) { run.halted = "Open Library isn't answering right now"; break; }
  }
  finishYearFill(state, run.stop || run.halted ? 'stopped' : 'done');
}

function stopYearFill() { if (_yearFill && _yearFill.running) { _yearFill.stop = true; paintYearFill(); } }

// Write every year found so far, once, to books still blank.
function applyYearFill(state) {
  const fill = [];
  for (const b of books) {
    const res = state.results[b.id];
    if (res && res.y && (res.r === 'found' || res.r === 'edition') && !res.applied && yearBlank(b)) fill.push([b, res]);
  }
  if (!fill.length) return 0;
  rememberUndo('books', `fill ${fill.length.toLocaleString()} first-published year${fill.length === 1 ? '' : 's'}`, [], fill.map(([b]) => b.id));
  for (const [b, res] of fill) { b.year = res.y; res.applied = true; }
  saveQuietly(fill.map(([b]) => b.id), 'year');
  state.applied = (state.applied || 0) + fill.length;
  return fill.length;
}

function finishYearFill(state, status) {
  const n = applyYearFill(state);
  state.status = status;
  writeYearFill(state);
  if (_yearFill) { _yearFill.running = false; _yearFill.applied = n; }
  if (typeof renderPage === 'function') renderPage();
  paintYearFill();
  flashBanner(n ? `Filled ${n.toLocaleString()} first-published year${n === 1 ? '' : 's'}.` : 'No first-published years were filled.', n > 0);
}

// A year picked from an ambiguous answer: an ordinary edit of that book.
function pickYearFill(id, y) {
  const b = books.find(x => String(x.id) === String(id));
  const state = readYearFill();
  if (b && yearBlank(b)) { b.year = y; save(); if (typeof renderPage === 'function') renderPage(); }
  if (state && state.results[id]) { state.results[id] = { r: 'picked', y, applied: true, typed: true }; writeYearFill(state); }
  paintYearFill();
}

// A year typed on a report row: an ordinary edit of that book (it counts for
// "Recently updated"), and blank clears it. The row is not repainted, so typing
// and tabbing down the list keeps its place; the field only shows it saved.
const YEAR_FILL_TYPED = /^\d{1,4}$/;
function typeYearFill(input) {
  const id = input.closest('li')?.dataset.id;
  const b = books.find(x => String(x.id) === String(id));
  const y = input.value.trim();
  if (!b) return;
  input.classList.remove('yf-saved');
  const bad = !!y && !YEAR_FILL_TYPED.test(y);
  input.classList.toggle('yf-bad', bad);
  input.setAttribute('aria-invalid', bad ? 'true' : 'false');
  if (bad || y === String(b.year == null ? '' : b.year).trim()) return;
  b.year = y;
  save();
  if (typeof renderPage === 'function') renderPage();
  input.classList.add('yf-saved');
  // Settled (see yearFillSettled); clearing the field un-settles it.
  const state = readYearFill();
  if (state && state.results[id]) { state.results[id].typed = true; writeYearFill(state); }
}

// A book whose year is settled, so the report no longer lists or counts it:
// one that has a year and was given it by hand — in the report (typed or
// picked) or anywhere else, such as the edit form. A book the run filled stays
// listed (to check) while it still holds the run's year; one with no answer
// (not found, skipped, unanswered, ambiguous) is settled by having any year.
function yearFillSettled(res, b) {
  if (!res || !b || yearBlank(b)) return false;
  if (res.typed) return true;
  if (res.r === 'found' || res.r === 'edition') return String(b.year).trim() !== String(res.y);
  return true;
}

// ── Sheet ─────────────────────────────────────────────────────────────
function yearFillCounts(state) {
  const c = { found: 0, edition: 0, ambiguous: 0, notfound: 0, noinfo: 0, error: 0, picked: 0 };
  if (state) {
    const byId = new Map(books.map(b => [String(b.id), b]));
    for (const [id, res] of Object.entries(state.results)) if (!yearFillSettled(res, byId.get(id))) c[res.r] = (c[res.r] || 0) + 1;
  }
  return c;
}

function paintYearFill() {
  const body = document.getElementById('yearFillBody');
  if (!body) return;
  const state = readYearFill();
  const run = _yearFill && _yearFill.running ? _yearFill : null;
  const head = '<div class="modal-title" id="yearFillTitle">Fill missing first-published years</div>';
  const close = '<button type="button" class="btn" onclick="closeYearFill()">Close</button>';
  const blank = books.filter(yearBlank).length;
  const pending = yearFillJobs(state && state.status !== 'done' ? state : null).length;

  if (run) {
    const pct = run.total ? Math.round(run.done / run.total * 100) : 100;
    const c = yearFillCounts(state);
    body.innerHTML = `${head}
      <div class="cover-dl-progress" role="progressbar" aria-valuemin="0" aria-valuemax="${run.total}" aria-valuenow="${run.done}" aria-label="Books checked">
        <div style="width:${pct}%"></div></div>
      <p class="cover-dl-status" role="status">${run.stop ? 'Stopping…' : run.waiting ? `Open Library asked us to slow down — waiting ${run.waiting}s…` : 'Checking…'}
        ${run.done.toLocaleString()} of ${run.total.toLocaleString()} · <b>${(c.found + c.edition).toLocaleString()} found</b></p>
      <p class="dupes-intro">The years are written when the run ends or you stop it. Keep this tab open;
        if it closes, the next run picks up where this one left off.</p>
      <div class="detail-actions"><span class="detail-spacer"></span>${close}
        <button type="button" class="btn" id="yearFillStop" onclick="stopYearFill()"${run.stop ? ' disabled' : ''}>Stop</button></div>`;
    return;
  }

  // Not running: an interrupted run, a finished one's report, or the start screen.
  const interrupted = state && state.status === 'running';
  const report = state && (state.status === 'done' || state.status === 'stopped' || interrupted) ? state : null;
  let reportHtml = '';
  if (report) {
    const c = yearFillCounts(report);
    const byId = new Map(books.map(b => [String(b.id), b]));
    const lists = Object.entries(YEAR_FILL_GROUPS).map(([r, g]) => {
      const items = Object.entries(report.results).filter(([id, res]) => yearFillGroupOf(res.r) === r && byId.has(id) && !yearFillSettled(res, byId.get(id)))
        .filter(([id, res]) => r !== 'ambiguous' || yearBlank(byId.get(id)));
      if (!items.length) return '';
      const li = items.slice(0, 200).map(([id, res]) => {
        const b = byId.get(id);
        const title = b.title || 'Untitled';
        const who = b.author ? ` <span class="muted">— ${esc(b.author)}</span>` : '';
        const year = String(b.year == null ? '' : b.year);
        // Every row's year can be typed or corrected in place.
        const field = `<input type="text" class="plain yf-year" inputmode="numeric" maxlength="4" autocomplete="off"
          placeholder="Year" value="${esc(year)}" aria-label="First published: ${esc(title)}" onchange="typeYearFill(this)">`;
        const picks = r === 'ambiguous' ? ` ${res.opts.map(y => `<button type="button" class="btn btn-sm" onclick="pickYearFill('${esc(String(id))}', '${esc(y)}')">${esc(y)}</button>`).join(' ')}` : '';
        return `<li data-id="${esc(String(id))}"><span class="yf-name">${esc(title)}${who}</span>${field}${picks}</li>`;
      }).join('');
      return `<details class="resolve-list yf-list" data-group="${r}"${r === 'ambiguous' ? ' open' : ''}><summary>${esc(g.label)} (${items.length.toLocaleString()})</summary>
        <ul>${li}${items.length > 200 ? `<li class="muted">…and ${(items.length - 200).toLocaleString()} more</li>` : ''}</ul></details>`;
    }).join('');
    const filled = report.applied || 0;
    const halted = _yearFill && _yearFill.halted ? ` ${esc(_yearFill.halted)}; run it again later to carry on.` : '';
    reportHtml = `<p class="cover-dl-status" role="status" id="yearFillSummary">${interrupted ? 'A run was interrupted.' : report.status === 'stopped' ? `Stopped.${halted}` : 'Done.'}
      <b>${filled.toLocaleString()} filled</b>${c.ambiguous ? ` · ${c.ambiguous.toLocaleString()} to pick` : ''}${c.notfound ? ` · ${c.notfound.toLocaleString()} not found` : ''}${c.noinfo ? ` · ${c.noinfo.toLocaleString()} skipped` : ''}${c.error ? ` · ${c.error.toLocaleString()} not answered` : ''}</p>
      ${lists}`;
  }

  const startLabel = report && report.status !== 'done' && pending ? `Continue (${pending.toLocaleString()} left)`
    : `Check ${blank.toLocaleString()} book${blank === 1 ? '' : 's'}`;
  const canStart = report && report.status !== 'done' ? pending > 0 : blank > 0;
  body.innerHTML = `${head}
    ${report ? '' : `<p class="dupes-intro">Asks Open Library when each book with no year was first published, and fills it in.
      Books that already have a year are never touched. It goes by the ISBNs on a book's copies, else by its exact title and author;
      when Open Library's answers disagree, the book is listed for you to pick instead of guessing.</p>
      ${blank ? `<p class="dupes-intro"><b>${blank.toLocaleString()}</b> book${blank === 1 ? ' has' : 's have'} no year.
        Open Library allows about one request a second, so this takes roughly ${Math.max(1, Math.ceil(blank * 1.3 / 60)).toLocaleString()} minute${blank * 1.3 / 60 > 1 ? 's' : ''}.
        Keep this tab open; you can stop at any point and continue later.</p>`
        : '<p class="dupes-intro"><b>Every book already has a year.</b></p>'}`}
    ${reportHtml}
    <div class="detail-actions"><span class="detail-spacer"></span>${close}
      ${canStart ? `<button type="button" class="btn btn-primary" id="yearFillStart" onclick="startYearFill()">${startLabel}</button>` : ''}
      ${report && report.status === 'done' && blank ? `<button type="button" class="btn" id="yearFillAgain" onclick="resetYearFill()">Check again</button>` : ''}
    </div>`;
}

// Forget a finished run, so every blank book is asked about again.
function resetYearFill() {
  localStorage.removeItem(YEAR_FILL_KEY);
  if (_yearFill && !_yearFill.running) _yearFill = null;
  paintYearFill();
}

function openYearFill() {
  // A run cut off by a closed tab after its last answer: write what it found.
  const state = readYearFill();
  if (state && state.status === 'running' && !(_yearFill && _yearFill.running) && !yearFillJobs(state).length) finishYearFill(state, 'done');
  paintYearFill();
  document.getElementById('yearFillModal').classList.add('open');
}

function closeYearFill() {
  document.getElementById('yearFillModal')?.classList.remove('open');
  // A running check carries on; reopening shows its progress.
}

function handleYearFillBackdrop(e) {
  if (e.target === document.getElementById('yearFillModal')) closeYearFill();
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.getElementById('yearFillModal')?.classList.contains('open')) closeYearFill();
});
