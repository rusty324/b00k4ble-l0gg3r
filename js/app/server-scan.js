// Server scan: what the media server's nightly scan (scan_media.py, run by
// scripts/nightly-scan.sh) found, read from <library folder>/scan/ in the
// data repo through the sync bridge in sync.js (window.ghScanFiles).
//
// It lists the books, films and shows on the server that the library does
// not have, the scan's "maybe the same book" guesses, and the library's
// ebooks, audiobooks, films and shows the scan did not find on the server.
// New titles import with one tap, the same way an import file does (new
// records only, never a change to an existing one). Where the scan's
// matching got it wrong, an answer ("already in the library as …", "not
// the same book", "on the server as …") is written to scan/matches.json,
// which the next scan reads. An answer names the server's entry by its own
// id (Calibre's uuid, Audiobookshelf's item id) when the report gives one,
// so an ebook and an audiobook of one title are told apart; an older report
// has only titles. A book is looked for per format: its ebook can be found
// and its audiobook missing. "Not on the server" is an answer too, kept
// across scans and devices. That file has two writers: this view, and you
// by hand on GitHub. So every answer re-reads it and merges into what is
// there, and retries when someone else wrote it in between.
//
// What has been answered or imported is hidden on this device until the
// next scan (a new scannedAt), which no longer lists it.

const SERVER_SCAN_HIDDEN_KEY = 'booklogger.serverScan.hidden';
let _serverScan = null;   // { loading, error, report, items, pick, busy, note }

function serverScanHidden(report) {
  try {
    const h = JSON.parse(localStorage.getItem(SERVER_SCAN_HIDDEN_KEY) || 'null');
    if (h && report && h.scannedAt === report.scannedAt && Array.isArray(h.keys)) return new Set(h.keys);
  } catch { /* a bad value means nothing is hidden */ }
  return new Set();
}

function hideServerScanItems(keys) {
  const report = _serverScan && _serverScan.report;
  if (!report) return;
  const hidden = serverScanHidden(report);
  keys.forEach(k => hidden.add(k));
  localStorage.setItem(SERVER_SCAN_HIDDEN_KEY, JSON.stringify({ scannedAt: report.scannedAt, keys: [...hidden] }));
}

const ssKey = (kind, title, id) => `${kind}:${String(title || '').toLowerCase()}${id != null ? `#${id}` : ''}`;

// The report's lists as rows, each with a key that stays the same across
// repaints and reloads of the same scan.
function serverScanItems(report) {
  const items = [];
  for (const rec of report.newBooks || []) items.push({ kind: 'new', key: ssKey('new', rec.title), rec });
  for (const m of report.maybeAlreadyInApp || []) items.push({ kind: 'maybe', key: ssKey('maybe', m.record && m.record.title), rec: m.record, inApp: m.inApp || {} });
  for (const rec of report.newMedia || []) items.push({ kind: 'newMedia', key: ssKey('newMedia', rec.title), rec });
  // Only what is held as a file can be on the server: a book with only a
  // physical copy, or a film or show held only on Blu-ray, DVD or streaming,
  // is never listed as missing, also from a report an older scanner wrote.
  const held = (list, id) => { const r = list.find(x => String(x.id) === String(id)); return r ? new Set((r.copies || []).map(c => String(c.format || '').toLowerCase())) : null; };
  const onServer = (list, id, formats) => { const h = held(list, id); return !h || formats.some(f => h.has(f)); };
  for (const b of (report.booksNotOnServer || []).filter(b => onServer(books, b.id, ['ebook', 'audio']))) items.push({ kind: 'missingBook', key: ssKey('missingBook', b.title, b.id), rec: b });
  for (const m of (report.mediaNotOnServer || []).filter(m => onServer(mediaLibrary, m.id, ['digital']))) items.push({ kind: 'missingMedia', key: ssKey('missingMedia', m.title, m.id), rec: m });
  return items.filter(i => i.rec && i.rec.title);
}

async function openServerScan() {
  document.getElementById('serverScanModal').classList.add('open');
  _serverScan = { loading: true };
  paintServerScan();
  const bridge = window.ghScanFiles;
  if (!bridge || !bridge.canSync()) {
    _serverScan = { error: 'nosync' };
    paintServerScan();
    return;
  }
  try {
    const f = await bridge.get('report.json');
    if (!f) { _serverScan = { error: 'none' }; paintServerScan(); return; }
    const report = JSON.parse(f.text);
    _serverScan = { report, items: serverScanItems(report), pick: null };
  } catch (err) {
    _serverScan = { error: 'read', detail: err && err.message ? err.message : String(err) };
  }
  paintServerScan();
}

function closeServerScan() {
  document.getElementById('serverScanModal').classList.remove('open');
  _serverScan = null;
}

function handleServerScanBackdrop(e) {
  if (e.target === document.getElementById('serverScanModal')) closeServerScan();
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.getElementById('serverScanModal')?.classList.contains('open')) closeServerScan();
});

function ssBookLine(r) {
  const who = r.author ? ` <span class="muted">— ${esc(r.author)}</span>` : '';
  const fmts = (r.copies || []).map(c => c.format).filter(Boolean);
  const held = r.recordedAs && r.recordedAs.length ? r.recordedAs : fmts;
  return `${esc(r.title)}${who}${held.length ? ` <span class="muted ss-note">· ${esc([...new Set(held)].join(', '))}</span>` : ''}`;
}

const SS_FORMAT = { ebook: 'ebook', audio: 'audiobook' };
const ssFormats = fmts => fmts.map(f => SS_FORMAT[f] || f).join(' and ');

// The formats of a missing book still without an answer on this device. An
// older report says only what it is recorded as.
const ssMissing = (item, hidden) => {
  const fmts = item.rec.missing || item.rec.recordedAs || [];
  return hidden ? fmts.filter(f => !hidden.has(`${item.key}|${f}`)) : fmts;
};

function ssMissingLine(item, hidden) {
  const r = item.rec;
  const who = r.author ? ` <span class="muted">— ${esc(r.author)}</span>` : '';
  const got = Object.keys(r.found || {});
  const fmts = ssMissing(item, hidden);
  const as = got.map(f => `${SS_FORMAT[f] || f} found${r.found[f][0] && r.found[f][0] !== r.title ? ` as “${r.found[f][0]}”` : ''}`).join(', ');
  return `${esc(r.title)}${who}<br><span class="muted ss-note">${fmts.length ? `No ${esc(fmts.map(f => SS_FORMAT[f] || f).join(' or '))} found` : 'Not found'}${as ? ` · ${esc(as)}` : ''}</span>`;
}

// The scan's guesses at what the server calls this book, a tap each.
function ssSuggestHtml(item, hidden, disabled) {
  const need = ssMissing(item, hidden);
  const all = _serverScan.report.scannedBooks || [];
  const near = (item.rec.suggest || []).map(id => all.find(x => x && x.serverId === id))
    .filter(x => x && !hidden.has(`entry:${x.serverId}`) && (x.formats || []).some(f => need.includes(f)));
  return near.length ? `<div class="ss-pick"><span class="muted ss-note">Is it one of these?</span><div class="ss-hits">${near.map(x =>
    `<button type="button" class="btn btn-sm" onclick="chooseServerScan({entry:${esc(JSON.stringify(x.serverId))}}, ${esc(JSON.stringify(item.key))})"${disabled}>${esc(x.title)} <span class="muted">— ${esc([x.author, ssFormats(x.formats || [])].filter(Boolean).join(' · '))}</span></button>`).join('')}</div></div>` : '';
}

function ssMediaLine(r) {
  const kind = r.type === 'tv' ? 'show' : 'film';
  const seasons = (r.copies || []).flatMap(c => c.seasons || []);
  return `${esc(r.title)}${r.year ? ` <span class="muted">(${esc(String(r.year))})</span>` : ''} <span class="muted ss-note">· ${kind}${seasons.length ? `, seasons ${esc(seasons.join(', '))}` : ''}</span>`;
}

function paintServerScan() {
  const body = document.getElementById('serverScanBody');
  if (!body || !_serverScan) return;
  const head = '<div class="modal-title" id="serverScanTitle">Server scan</div>';
  const close = '<button type="button" class="btn" onclick="closeServerScan()">Close</button>';
  const foot = extra => `<div class="detail-actions"><span class="detail-spacer"></span>${extra || ''}${close}</div>`;
  const st = _serverScan;
  if (st.loading) { body.innerHTML = `${head}<p class="dupes-intro" role="status">Reading the latest scan…</p>${foot()}`; return; }
  if (st.error) {
    const msg = st.error === 'nosync'
      ? 'The scan results live in your data repo, so this needs sync set up on this device (⋯ → Sync).'
      : st.error === 'none'
        ? `No scan results yet. The media server's nightly scan writes them to <code>${esc(window.ghScanFiles.path('report.json'))}</code>.`
        : `Could not read the scan results: ${esc(st.detail || '')}`;
    body.innerHTML = `${head}<p class="dupes-intro" id="serverScanError">${msg}</p>${foot()}`;
    return;
  }

  const r = st.report;
  const hidden = serverScanHidden(r);
  const shown = st.items.filter(i => !hidden.has(i.key));
  const of = kind => shown.filter(i => i.kind === kind);
  const when = r.scannedAt ? new Date(r.scannedAt) : null;
  const whenText = when && !isNaN(when) ? when.toLocaleString() : (r.scannedAt || 'an unknown time');
  const busy = st.busy ? ' disabled' : '';
  const btn = (label, call, cls = '') => `<button type="button" class="btn btn-sm ${cls}" onclick="${call}"${busy}>${label}</button>`;
  const q = s => esc(JSON.stringify(s));   // a key, safe inside an onclick="…"

  const row = (item, line, actions, more = '') => {
    const picking = st.pick && st.pick.key === item.key;
    return `<li data-key="${esc(item.key)}"><div class="ss-row"><span class="ss-name">${line}</span>${actions}</div>${picking ? ssPickerHtml(item) : more}</li>`;
  };
  // Every list starts open; one you fold stays folded through repaints.
  const folded = new Set([...body.querySelectorAll('details.ss-list[id]')].filter(d => !d.open).map(d => d.id));
  const list = (id, label, items, html, intro, extra) => items.length ? `
    <details class="resolve-list ss-list" id="${id}"${folded.has(id) ? '' : ' open'}><summary>${esc(label)} (${items.length.toLocaleString()})</summary>
      ${intro ? `<p class="muted ss-note">${intro}</p>` : ''}${extra || ''}<ul>${items.map(html).join('')}</ul></details>` : '';

  const newBooks = of('new'), maybe = of('maybe'), newMedia = of('newMedia');
  const missing = of('missingBook'), missMedia = of('missingMedia');
  const missBooks = missing.filter(i => !i.rec.found), halfBooks = missing.filter(i => i.rec.found);
  const missRow = i => row(i, ssMissingLine(i, hidden),
    btn('On the server as…', `pickServerScan(${q(i.key)})`) + btn('Not on the server', `elsewhereServerScan(${q(i.key)})`),
    ssSuggestHtml(i, hidden, busy));

  const sections = [
    list('ssNew', 'New books on the server', newBooks, i => row(i, ssBookLine(i.rec),
      btn('Import', `importServerScan([${q(i.key)}])`, 'btn-primary') + btn('Already in library…', `pickServerScan(${q(i.key)})`)),
    'Not in your library. Import adds them as new books; if one is already there under another name, say which, and the next scan stops listing it.',
    newBooks.length > 1 ? `<p class="ss-all">${btn(`Import all (${newBooks.length.toLocaleString()})`, 'importServerScan(null, \'new\')', 'btn-primary')}</p>` : ''),
    list('ssMaybe', 'Maybe already in your library', maybe, i => row(i,
      `${ssBookLine(i.rec)}<br><span class="muted ss-note">looks like your “${esc(i.inApp.title || '')}”${i.inApp.author ? ` by ${esc(i.inApp.author)}` : ''}</span>`,
      btn('Same book', `answerServerScan(${q(i.key)}, 'same')`, 'btn-primary') + btn('Not the same', `answerServerScan(${q(i.key)}, 'different')`)
      + btn('Not the same, import', `answerServerScan(${q(i.key)}, 'different', true)`) + btn('Another book…', `pickServerScan(${q(i.key)})`)),
    'The scan thinks these are books you have under a slightly different title.'),
    list('ssNewMedia', 'New films and shows on the server', newMedia, i => row(i, ssMediaLine(i.rec),
      btn('Import', `importServerScan([${q(i.key)}])`, 'btn-primary') + btn('Already in library…', `pickServerScan(${q(i.key)})`)),
    '', newMedia.length > 1 ? `<p class="ss-all">${btn(`Import all (${newMedia.length.toLocaleString()})`, 'importServerScan(null, \'newMedia\')', 'btn-primary')}</p>` : ''),
    list('ssMissBooks', 'In your library, not found on the server', missBooks, missRow,
    'Ebooks and audiobooks in your library the scan did not find. If one is on the server under another name, pick it. If you hold it elsewhere (Kindle, Audible), “Not on the server” stops later scans listing it.'),
    list('ssHalfBooks', 'One format found, another not', halfBooks, missRow,
      'Your library has these as an ebook and an audiobook, and the scan found only one of them.'),
    list('ssMissMedia', 'Films and shows not found on the server', missMedia, i => row(i, ssMediaLine(i.rec),
      btn('On the server as…', `pickServerScan(${q(i.key)})`) + btn('Not on the server', `elsewhereServerScan(${q(i.key)})`))),
  ].join('');

  // Changes to books you have, one tap each. These start folded; one you
  // open stays open.
  const open = new Set([...body.querySelectorAll('details.ss-list[id]')].filter(d => d.open).map(d => d.id));
  const fixList = (id, kind, label, intro, line, actions, all) => {
    const rows = ssFixRows(kind);
    return rows.length ? `
    <details class="resolve-list ss-list" id="${id}"${open.has(id) ? ' open' : ''}><summary>${esc(label)} (${rows.length.toLocaleString()})</summary>
      <p class="muted ss-note">${intro}</p>${rows.length > 1 ? `<p class="ss-all">${all(rows.length.toLocaleString())}</p>` : ''}
      <ul>${rows.slice(0, 300).map(x => `<li data-key="${esc(x.key)}"><div class="ss-row"><span class="ss-name">${line(x)}</span>${actions(x)}</div></li>`).join('')}
      ${rows.length > 300 ? `<li class="muted ss-note">…and ${(rows.length - 300).toLocaleString()} more</li>` : ''}</ul></details>` : '';
  };
  const note = s => `<br><span class="muted ss-note">${s}</span>`;
  const idText = ids => ['isbn', 'asin'].filter(k => ids && ids[k]).map(k => `${k.toUpperCase()} ${esc(ids[k])}`).join(' · ');
  const who = x => `${esc(x.title)}${x.author ? ` <span class="muted">— ${esc(x.author)}</span>` : ''}`;
  const addBtns = kind => [x => btn('Add', `applyServerScanFix('${kind}', ${q(x.key)})`, 'btn-primary'), n => btn(`Add all (${n})`, `applyServerScanFix('${kind}')`, 'btn-primary')];
  const edits = [
    fixList('ssAddCopies', 'copies', 'Copies to add to books you have',
      'The server has these books in a format your library does not list. Add records that copy, with its ISBN, ASIN and narrator when the server knows them.',
      x => who(x) + note(`Add ${esc(ssFormats(x.add))}${x.add.map(f => idText((x.ids || {})[f])).filter(Boolean).map(t => ` · ${t}`).join('')}${(x.files || [])[0] ? `<br>${esc(x.files[0])}` : ''}`), ...addBtns('copies')),
    fixList('ssAddIds', 'ids', 'ISBNs and ASINs to add',
      'Your library has the copy without the number the server knows for it. Add fills only blanks.',
      x => who(x) + note(`${esc(SS_FORMAT[x.format] || x.format)} · ${idText(x)}`), ...addBtns('ids')),
    fixList('ssDiffIds', 'differ', 'ISBNs and ASINs that differ',
      'Your copy has one number and the server another. Usually two editions of one book; now and then a wrong match or a typo. “Keep mine” is remembered until the server’s number changes.',
      x => who(x) + note(`${esc(SS_FORMAT[x.format] || x.format)} ${x.kind.toUpperCase()}<br>Yours: ${esc(x.app)}<br>Server: ${esc(x.server)}`),
      x => btn('Keep mine', `keepServerScanIds(${q(x.key)})`) + btn('Use server’s', `applyServerScanFix('differ', ${q(x.key)})`),
      n => btn(`Keep all mine (${n})`, 'keepServerScanIds()')),
  ].join('');

  const fixes = [
    ['Seasons to add', r.seasonsToAdd, x => `${esc(x.title)} <span class="muted">— seasons ${esc((x.addSeasons || []).join(', '))}</span>`, 'ssSeasons'],
    ['Needs a look', r.needsALook, x => `${esc(x.title || '')} <span class="muted">— ${esc(x.why || '')}</span>`, 'ssLook'],
  ].filter(([, rows]) => rows && rows.length).map(([label, rows, line, id]) => `
    <details class="resolve-list ss-list" id="${id}"${open.has(id) ? ' open' : ''}><summary>${esc(label)} (${rows.length.toLocaleString()})</summary>
      <ul>${rows.slice(0, 300).map(x => `<li>${line(x)}</li>`).join('')}</ul></details>`).join('');

  // A repaint keeps every list, and the window, where it was scrolled to.
  const box = body.closest('.modal'), top = box ? box.scrollTop : 0;
  const scrolls = [...body.querySelectorAll('details.ss-list[id] > ul')].map(u => [u.parentElement.id, u.scrollTop]);
  body.innerHTML = `${head}
    <p class="dupes-intro">Scanned ${esc(whenText)}. Your answers are saved to <code>${esc(window.ghScanFiles.path('matches.json'))}</code>
      for the next scan, and answered titles stay hidden here until then.</p>
    ${st.note ? `<p class="cover-dl-status" role="status" id="serverScanNote">${esc(st.note)}${st.undo && st.undo === _undo[_undo.length - 1] ? ` ${btn('Undo', 'undoServerScanFix()')}` : ''}</p>` : ''}
    ${sections || edits || '<p class="dupes-intro" id="serverScanClear"><b>Nothing to sort out.</b> The server and your library agree.</p>'}
    ${sections ? edits : ''}
    ${fixes ? `<p class="muted ss-note">To fix by hand (an import only adds new titles):</p>${fixes}` : ''}
    ${foot()}`;
  for (const [id, y] of scrolls) { const u = document.querySelector(`#${id} > ul`); if (u) u.scrollTop = y; }
  if (box) box.scrollTop = top;
  const input = body.querySelector('.ss-pick input');
  if (input) { input.focus(); paintServerScanHits(); }
}

// ─── picking the title an item really is ───────────────────────────────
// New and maybe rows pick a library title; missing rows pick a scanned one.
function ssPickPool(item) {
  const st = _serverScan;
  const hidden = serverScanHidden(st.report);
  if (item.kind === 'new' || item.kind === 'maybe') {
    return books.filter(b => !b.deleted).map(b => ({ id: b.id, title: b.title || '', sub: b.author || '' }));
  }
  if (item.kind === 'newMedia') {
    return mediaLibrary.filter(m => !m.deleted).map(m => ({ id: m.id, title: m.title || '', sub: [m.year, m.type === 'tv' ? 'show' : 'film'].filter(Boolean).join(' · ') }));
  }
  // Every title on the server, when the report lists them (scanner from
  // 2026-12-31 on), else only the ones the scan could not match.
  if (item.kind === 'missingBook' && (st.report.scannedBooks || []).some(x => x && x.serverId)) {
    // By server id: entries in a format it is missing first, and of those the ones matched to no book.
    const need = ssMissing(item, hidden);
    const rank = x => ((x.formats || []).some(f => need.includes(f)) ? 0 : 2) + (x.inApp != null ? 1 : 0);
    return st.report.scannedBooks.filter(x => x && x.title && x.serverId && !hidden.has(`entry:${x.serverId}`))
      .map((x, i) => [rank(x), i, { entry: x.serverId, title: x.title, sub: [x.author, ssFormats(x.formats || [])].filter(Boolean).join(' · ') }])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);
  }
  const wanted = item.kind === 'missingBook' ? ['new', 'maybe'] : ['newMedia'];
  const unmatched = st.items.filter(i => wanted.includes(i.kind) && !hidden.has(i.key))
    .map(i => ({ key: i.key, title: i.rec.title, sub: i.kind === 'newMedia' ? String(i.rec.year || '') : (i.rec.author || '') }));
  const all = item.kind === 'missingBook' ? st.report.scannedBooks : st.report.scannedMedia;
  if (!Array.isArray(all) || !all.length) return unmatched;
  const seen = new Set(unmatched.map(u => u.title.toLowerCase()));
  return [...unmatched, ...all.filter(x => x && x.title && !seen.has(String(x.title).toLowerCase())).map(x => ({
    scanned: x.title, title: x.title,
    sub: item.kind === 'missingBook' ? [x.author, (x.formats || []).join(', ')].filter(Boolean).join(' · ') : [x.year, x.type === 'tv' ? 'show' : 'film'].filter(Boolean).join(' · '),
  }))];
}

function ssPickerHtml(item) {
  const scanned = item.kind === 'missingBook' || item.kind === 'missingMedia';
  const what = scanned ? 'the title the server has it under' : item.kind === 'newMedia' ? 'the film or show in your library' : 'the book in your library';
  return `<div class="ss-pick"><input type="search" class="plain" id="serverScanSearch" autocomplete="off"
      placeholder="Search ${what}" aria-label="Search ${what}" value="${esc(_serverScan.pick.q || '')}" oninput="searchServerScan(this.value)">
    <div class="ss-hits" id="serverScanHits"></div>
    <div><button type="button" class="btn btn-sm" onclick="pickServerScan(null)">Cancel</button></div></div>`;
}

function paintServerScanHits() {
  const box = document.getElementById('serverScanHits');
  const st = _serverScan;
  if (!box || !st || !st.pick) return;
  const item = st.items.find(i => i.key === st.pick.key);
  const words = String(st.pick.q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const pool = ssPickPool(item);
  const hits = (words.length ? pool.filter(p => words.every(w => `${p.title} ${p.sub}`.toLowerCase().includes(w))) : pool).slice(0, 8);
  box.innerHTML = hits.length ? hits.map(p => {
    const arg = p.entry != null ? `{entry:${esc(JSON.stringify(p.entry))}}` : p.key != null ? `{key:${esc(JSON.stringify(p.key))}}`
      : p.scanned != null ? `{scanned:${esc(JSON.stringify(p.scanned))}}` : `{id:${esc(JSON.stringify(p.id))}}`;
    return `<button type="button" class="btn btn-sm" onclick="chooseServerScan(${arg})">${esc(p.title)}${p.sub ? ` <span class="muted">— ${esc(p.sub)}</span>` : ''}</button>`;
  }).join('') : `<span class="muted ss-note">${pool.length ? 'No match.' : 'Nothing to pick from.'}</span>`;
}

function pickServerScan(key) {
  if (!_serverScan) return;
  _serverScan.pick = key ? { key, q: '' } : null;
  paintServerScan();
}

function searchServerScan(q) {
  if (!_serverScan || !_serverScan.pick) return;
  _serverScan.pick.q = q;
  paintServerScanHits();
}

// ─── answers, written to scan/matches.json ─────────────────────────────
// change(doc) edits the file's contents in place. Re-read every time, so an
// answer never overwrites one written meanwhile on another device or by hand.
async function writeServerScanMatches(change, message) {
  const bridge = window.ghScanFiles;
  for (let attempt = 0; ; attempt++) {
    const f = await bridge.get('matches.json');
    let doc = {};
    if (f) {
      doc = JSON.parse(f.text || '{}');
      if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('scan/matches.json is not a JSON object; fix it on GitHub first');
    }
    for (const k of ['same', 'sameMedia']) if (!doc[k] || typeof doc[k] !== 'object' || Array.isArray(doc[k])) doc[k] = {};
    for (const k of ['different', 'notOnServerMedia']) if (!Array.isArray(doc[k])) doc[k] = [];
    if (!doc.keepIds || typeof doc.keepIds !== 'object' || Array.isArray(doc.keepIds)) doc.keepIds = {};
    if (!doc.notOnServer || typeof doc.notOnServer !== 'object' || Array.isArray(doc.notOnServer)) doc.notOnServer = {};
    change(doc);
    try {
      await bridge.put('matches.json', JSON.stringify(doc, null, 2) + '\n', f ? f.sha : null, message);
      return;
    } catch (err) {
      if (err && err.name === 'ConflictError' && attempt < 3) continue;
      throw err;
    }
  }
}

const ssSameKey = (doc, title) => {
  // The scanner compares titles loosely; drop an older answer for the same
  // title in other capitals so the file holds one answer per title.
  for (const map of [doc.same, doc.sameMedia]) for (const k of Object.keys(map)) if (k.toLowerCase() === title.toLowerCase() && k !== title) delete map[k];
  doc.different = doc.different.filter(t => String(t).toLowerCase() !== title.toLowerCase());
};

// A scanned book's names in an answer: the server's ids for it, or from an
// older scanner its title. An answer by id leaves no other for the same entry.
const ssNames = rec => (rec.serverIds && rec.serverIds.length ? rec.serverIds : [rec.title]);
const ssSame = (doc, rec, id) => { ssSameKey(doc, rec.title); for (const n of ssNames(rec)) { ssSameKey(doc, n); doc.same[n] = id; } };
const ssDifferent = (doc, rec) => { ssSameKey(doc, rec.title); delete doc.same[rec.title]; for (const n of ssNames(rec)) { ssSameKey(doc, n); delete doc.same[n]; doc.different.push(n); } };

async function ssAnswer(change, message, hideKeys, note, after) {
  const st = _serverScan;
  st.busy = true; st.note = 'Saving…'; paintServerScan();
  try {
    await writeServerScanMatches(change, message);
    hideServerScanItems(hideKeys);
    if (after) after();
    st.note = note;
  } catch (err) {
    st.note = `Not saved: ${err && err.message ? err.message : err}. Nothing was changed; try again.`;
  }
  st.busy = false; st.pick = null;
  paintServerScan();
}

// A maybe row: the scan's guess is right ('same'), or wrong ('different').
function answerServerScan(key, answer, andImport) {
  const st = _serverScan;
  const item = st && st.items.find(i => i.key === key);
  if (!item || st.busy) return;
  const title = item.rec.title;
  if (answer === 'same') {
    return ssAnswer(doc => ssSame(doc, item.rec, item.inApp.id != null ? item.inApp.id : item.inApp.title),
      `Scan answer: "${title}" is "${item.inApp.title}"`, [key], `Saved: “${title}” is your “${item.inApp.title}”.`);
  }
  return ssAnswer(doc => ssDifferent(doc, item.rec),
    `Scan answer: "${title}" is a different book`, [key],
    andImport ? `Saved, and “${title}” imported as a new book.` : `Saved: “${title}” is a different book; the next scan lists it as new.`,
    andImport ? () => ssImportRecords([item]) : null);
}

// A pick from the picker: a library record ({id}) for a scanned row, or a
// scanned row ({key}), title ({scanned}) or server entry ({entry}) for a
// missing one. key: the row, when it is not the one being searched for.
function chooseServerScan(choice, key) {
  const st = _serverScan;
  const from = key || (st && st.pick && st.pick.key);
  const item = st && from && st.items.find(i => i.key === from);
  if (!item || st.busy) return;
  if (choice.entry != null) {
    const x = (st.report.scannedBooks || []).find(e => e && e.serverId === choice.entry);
    if (!x) return;
    // Only the formats this entry is are settled; the row stays for the rest.
    const open = ssMissing(item, serverScanHidden(st.report));
    const got = open.filter(f => (x.formats || []).includes(f));
    const rest = open.filter(f => !got.includes(f));
    const hide = [`entry:${x.serverId}`, ...got.map(f => `${item.key}|${f}`), ...(rest.length ? [] : [item.key])];
    // Its own "new" or "maybe" row goes too, once every entry of it is answered.
    const hidden = serverScanHidden(st.report);
    for (const i of st.items) {
      const ids = (i.kind === 'new' || i.kind === 'maybe') && i.rec.serverIds;
      if (ids && ids.includes(x.serverId) && ids.every(id => id === x.serverId || hidden.has(`entry:${id}`))) hide.push(i.key);
    }
    return ssAnswer(doc => ssSame(doc, { title: x.title, serverIds: [x.serverId] }, item.rec.id),
      `Scan answer: "${x.title}" is "${item.rec.title}"`, hide,
      `Saved: your “${item.rec.title}” is “${x.title}” on the server.${rest.length ? ` Its ${ssFormats(rest)} is still not found.` : ''}`);
  }
  if (choice.id != null) {
    const media = item.kind === 'newMedia';
    const rec = (media ? mediaLibrary : books).find(x => String(x.id) === String(choice.id));
    if (!rec) return;
    const title = item.rec.title;
    return ssAnswer(doc => { if (media) { ssSameKey(doc, title); doc.sameMedia[title] = rec.id; } else ssSame(doc, item.rec, rec.id); },
      `Scan answer: "${title}" is "${rec.title}"`, [item.key], `Saved: “${title}” is your “${rec.title}”.`);
  }
  // A scanned row, or any title the server has (one the scan matched to
  // something else included: the answer overrides that match).
  const scanned = choice.key != null ? st.items.find(i => i.key === choice.key) : null;
  const title = scanned ? scanned.rec.title : choice.scanned;
  if (!title) return;
  const media = item.kind === 'missingMedia';
  return ssAnswer(doc => { ssSameKey(doc, title); (media ? doc.sameMedia : doc.same)[title] = item.rec.id; },
    `Scan answer: "${title}" is "${item.rec.title}"`, scanned ? [item.key, scanned.key] : [item.key], `Saved: your “${item.rec.title}” is “${title}” on the server.`);
}

// "Not on the server": held elsewhere, so no later scan lists it.
function elsewhereServerScan(key) {
  const st = _serverScan;
  const item = st && st.items.find(i => i.key === key);
  if (!item || st.busy) return;
  const id = String(item.rec.id);
  if (item.kind === 'missingMedia') {
    return ssAnswer(doc => { if (!doc.notOnServerMedia.some(x => String(x) === id)) doc.notOnServerMedia.push(item.rec.id); },
      `Scan answer: "${item.rec.title}" is not on the server`, [key], `Saved: “${item.rec.title}” is not on the server, and won't be listed again.`);
  }
  const fmts = ssMissing(item, serverScanHidden(st.report));
  return ssAnswer(doc => { const was = Array.isArray(doc.notOnServer[id]) ? doc.notOnServer[id] : []; doc.notOnServer[id] = [...new Set([...was, ...fmts])]; },
    `Scan answer: the ${ssFormats(fmts)} of "${item.rec.title}" is not on the server`, [key],
    `Saved: the ${ssFormats(fmts)} of “${item.rec.title}” is not on the server, and won't be listed again.`);
}

// ─── changes to books you have ─────────────────────────────────────────
// Copies, ISBNs and ASINs the server has and the library does not, and the
// ones that differ. What is listed is checked against the library as it is
// now, so a row goes once the book has it, here or by hand, and comes back
// with Undo.
const ssCopiesOf = (b, format) => (b.copies || []).filter(c => c.format === format);
const ssIsbn = v => {   // an ISBN-10 as its ISBN-13
  const s = cleanIsbn(v);
  if (!/^\d{9}[\dX]$/.test(s)) return s;
  const d = '978' + s.slice(0, 9);
  return d + (10 - [...d].reduce((n, c, i) => n + c * (i % 2 ? 3 : 1), 0) % 10) % 10;
};
const ssSameId = (kind, a, b) => (kind === 'isbn' ? ssIsbn(a) === ssIsbn(b) : cleanAsin(a) === cleanAsin(b));

function ssFixRows(kind) {
  const r = _serverScan.report;
  const byId = new Map(books.filter(b => !b.deleted).map(b => [String(b.id), b]));
  const rows = [];
  if (kind === 'copies') {
    for (const x of r.bookCopiesToAdd || []) {
      const b = byId.get(String(x.id));
      const add = b ? (x.add || []).filter(f => SS_FORMAT[f] && !ssCopiesOf(b, f).length) : [];
      if (add.length) rows.push({ ...x, add, title: b.title, author: b.author, key: `copies:${x.id}:${add.join('+')}` });
    }
  } else if (kind === 'ids') {
    for (const x of r.identifiersToAdd || []) {
      const b = byId.get(String(x.id)), copies = b ? ssCopiesOf(b, x.format) : [];
      const { isbn, asin, ...rest } = x, lack = {};
      for (const [k, v] of [['isbn', isbn], ['asin', asin]]) if (v && copies.length && !copies.some(c => c[k])) lack[k] = v;
      if (lack.isbn || lack.asin) rows.push({ ...rest, ...lack, title: b.title, author: b.author, key: `ids:${x.id}:${x.format}` });
    }
  } else {
    const hidden = serverScanHidden(r);
    for (const x of r.identifiersDiffer || []) {
      if (!x || !['isbn', 'asin'].includes(x.kind)) continue;
      const b = byId.get(String(x.id)), copies = b ? ssCopiesOf(b, x.format) : [];
      const key = `differ:${x.id}:${x.format}:${x.kind}:${x.server}`;
      if (!hidden.has(key) && copies.some(c => c[x.kind] && ssSameId(x.kind, c[x.kind], x.app)) && !copies.some(c => c[x.kind] && ssSameId(x.kind, c[x.kind], x.server))) {
        rows.push({ ...x, title: b.title, author: b.author, key });
      }
    }
  }
  const seen = new Set();   // two server entries can say the same of one book
  return rows.filter(x => !seen.has(x.key) && seen.add(x.key));
}

// One row's change (key), or every row's of its list. One Undo for the lot.
function applyServerScanFix(kind, key) {
  const st = _serverScan;
  if (!st || st.busy) return;
  const rows = ssFixRows(kind).filter(x => key == null || x.key === key);
  if (!rows.length) return;
  const many = n => n.toLocaleString();
  const label = rows.length === 1
    ? (kind === 'copies' ? `Added the ${ssFormats(rows[0].add)} to “${rows[0].title}”`
      : kind === 'ids' ? `Added the ${SS_FORMAT[rows[0].format] || rows[0].format} ${['isbn', 'asin'].filter(k => rows[0][k]).map(k => k.toUpperCase()).join(' and ')} of “${rows[0].title}”`
        : `Changed the ${SS_FORMAT[rows[0].format] || rows[0].format} ${rows[0].kind.toUpperCase()} of “${rows[0].title}”`)
    : kind === 'copies' ? `Added copies to ${many(rows.length)} books` : `Added the ISBN or ASIN of ${many(rows.length)} copies`;
  const ids = [...new Set(rows.map(x => String(x.id)))];
  rememberUndo('books', label, [], books.filter(b => ids.includes(String(b.id))).map(b => b.id));
  st.undo = _undo[_undo.length - 1];
  const changes = new Map();
  for (const x of rows) changes.set(String(x.id), [...(changes.get(String(x.id)) || []), x]);
  books = books.map(b => {
    const todo = changes.get(String(b.id));
    if (!todo) return b;
    const copies = (b.copies || []).map(c => ({ ...c }));
    for (const x of todo) {
      if (kind === 'copies') {
        for (const format of x.add) copies.push({ format, ...((x.ids || {})[format] || {}), ...(format === 'audio' && x.narrator ? { narrator: x.narrator } : {}) });
      } else if (kind === 'ids') {
        const c = copies.find(c => c.format === x.format);
        for (const k of ['isbn', 'asin']) if (x[k]) c[k] = x[k];
      } else {
        copies.find(c => c.format === x.format && c[x.kind] && ssSameId(x.kind, c[x.kind], x.app))[x.kind] = x.server;
      }
    }
    return normalizeBook({ ...b, copies });
  });
  save();
  renderPage();
  st.note = `${label}.`;
  st.pick = null;
  paintServerScan();
}

function undoServerScanFix() {
  const st = _serverScan;
  if (!st || st.busy || !st.undo || st.undo !== _undo[_undo.length - 1]) return;
  const label = st.undo.label;
  st.undo = null;
  undoLast();
  st.note = `Undone: ${label.charAt(0).toLowerCase()}${label.slice(1)}.`;
  paintServerScan();
}

// "Keep mine", for one differing number or all of them: later scans leave it
// out, until the server has yet another.
function keepServerScanIds(key) {
  const st = _serverScan;
  if (!st || st.busy) return;
  const rows = ssFixRows('differ').filter(x => key == null || x.key === key);
  if (!rows.length) return;
  const what = rows.length === 1 ? `the ${rows[0].kind.toUpperCase()} of “${rows[0].title}”` : `your ${rows.length.toLocaleString()} ISBNs and ASINs`;
  return ssAnswer(doc => {
    for (const x of rows) {
      const was = Array.isArray(doc.keepIds[x.id]) ? doc.keepIds[x.id] : [];
      doc.keepIds[x.id] = [...new Set([...was, `${x.kind}:${x.server}`])];
    }
  }, `Scan answer: keep ${rows.length === 1 ? `the ${rows[0].kind.toUpperCase()} of "${rows[0].title}"` : `${rows.length} ISBNs and ASINs`}`,
  rows.map(x => x.key), `Saved: kept ${what} as ${rows.length === 1 ? 'it is' : 'they are'}.`);
}

// ─── import ────────────────────────────────────────────────────────────
// The same path as an import file: new ids only, never a change to a record
// already there. Returns how many were added.
function ssImportRecords(items) {
  const bookItems = items.filter(i => i.kind === 'new' || i.kind === 'maybe');
  const mediaItems = items.filter(i => i.kind === 'newMedia');
  let added = 0;
  if (bookItems.length) {
    const have = new Set(books.map(b => b.id));
    const fresh = bookItems.map(({ rec: { serverIds, ...rec } }) => reviveIfDeleted('books', normalizeBook(rec))).filter(b => !have.has(b.id));
    if (fresh.length) { books = [...books, ...fresh]; save(); added += fresh.length; }
  }
  if (mediaItems.length) {
    const have = new Set(mediaLibrary.map(m => m.id));
    const fresh = mediaItems.map(i => reviveIfDeleted('media', normalizeMediaItem({ ...i.rec }))).filter(m => !have.has(m.id));
    if (fresh.length) { mediaLibrary = [...mediaLibrary, ...fresh]; saveMedia(); added += fresh.length; }
  }
  hideServerScanItems(items.map(i => i.key));
  if (added) renderPage();
  return added;
}

// keys: the rows to import, or null for every shown row of one kind.
function importServerScan(keys, kind) {
  const st = _serverScan;
  if (!st || st.busy) return;
  const hidden = serverScanHidden(st.report);
  const items = keys ? st.items.filter(i => keys.includes(i.key)) : st.items.filter(i => i.kind === kind && !hidden.has(i.key));
  if (!items.length) return;
  const n = ssImportRecords(items);
  const what = items.some(i => i.kind === 'newMedia') ? ['title', 'titles'] : ['book', 'books'];
  st.note = items.length === 1 ? `Imported “${items[0].rec.title}”.` : `Imported ${n.toLocaleString()} ${n === 1 ? what[0] : what[1]}.`;
  st.pick = null;
  paintServerScan();
}
