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
// which the next scan reads. That file has two writers: this view, and you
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

  const row = (item, line, actions) => {
    const picking = st.pick && st.pick.key === item.key;
    return `<li data-key="${esc(item.key)}"><div class="ss-row"><span class="ss-name">${line}</span>${actions}</div>${picking ? ssPickerHtml(item) : ''}</li>`;
  };
  // Every list starts open; one you fold stays folded through repaints.
  const folded = new Set([...body.querySelectorAll('details.ss-list[id]')].filter(d => !d.open).map(d => d.id));
  const list = (id, label, items, html, intro, extra) => items.length ? `
    <details class="resolve-list ss-list" id="${id}"${folded.has(id) ? '' : ' open'}><summary>${esc(label)} (${items.length.toLocaleString()})</summary>
      ${intro ? `<p class="muted ss-note">${intro}</p>` : ''}${extra || ''}<ul>${items.map(html).join('')}</ul></details>` : '';

  const newBooks = of('new'), maybe = of('maybe'), newMedia = of('newMedia');
  const missBooks = of('missingBook'), missMedia = of('missingMedia');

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
    list('ssMissBooks', 'In your library, not found on the server', missBooks, i => row(i, ssBookLine(i.rec),
      btn('On the server as…', `pickServerScan(${q(i.key)})`) + btn('Hide', `dismissServerScan(${q(i.key)})`)),
    'Ebooks and audiobooks in your library the scan did not find. If one is on the server under another name, pick it.'),
    list('ssMissMedia', 'Films and shows not found on the server', missMedia, i => row(i, ssMediaLine(i.rec),
      btn('On the server as…', `pickServerScan(${q(i.key)})`) + btn('Hide', `dismissServerScan(${q(i.key)})`))),
  ].join('');

  const fixes = [
    ['Copies to add to books you have', r.bookCopiesToAdd, x => `${esc(x.title)} <span class="muted">— add ${esc((x.add || []).join(', '))}</span>`],
    ['ISBNs and ASINs to add', r.identifiersToAdd, x => `${esc(x.title)} <span class="muted">— ${esc(x.format || '')} ${x.isbn ? `ISBN ${esc(x.isbn)}` : ''} ${x.asin ? `ASIN ${esc(x.asin)}` : ''}</span>`],
    ['Seasons to add', r.seasonsToAdd, x => `${esc(x.title)} <span class="muted">— seasons ${esc((x.addSeasons || []).join(', '))}</span>`],
    ['Needs a look', r.needsALook, x => `${esc(x.title || '')} <span class="muted">— ${esc(x.why || '')}</span>`],
  ].filter(([, rows]) => rows && rows.length).map(([label, rows, line]) => `
    <details class="resolve-list ss-list"><summary>${esc(label)} (${rows.length.toLocaleString()})</summary>
      <ul>${rows.slice(0, 300).map(x => `<li>${line(x)}</li>`).join('')}</ul></details>`).join('');

  body.innerHTML = `${head}
    <p class="dupes-intro">Scanned ${esc(whenText)}. Your answers are saved to <code>${esc(window.ghScanFiles.path('matches.json'))}</code>
      for the next scan, and answered titles stay hidden here until then.</p>
    ${st.note ? `<p class="cover-dl-status" role="status" id="serverScanNote">${esc(st.note)}</p>` : ''}
    ${sections || '<p class="dupes-intro" id="serverScanClear"><b>Nothing to sort out.</b> The server and your library agree.</p>'}
    ${fixes ? `<p class="muted ss-note">To fix by hand (an import only adds new titles):</p>${fixes}` : ''}
    ${foot()}`;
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
    const arg = p.key != null ? `{key:${esc(JSON.stringify(p.key))}}`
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
    if (!Array.isArray(doc.different)) doc.different = [];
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
    return ssAnswer(doc => { ssSameKey(doc, title); doc.same[title] = item.inApp.id != null ? item.inApp.id : item.inApp.title; },
      `Scan answer: "${title}" is "${item.inApp.title}"`, [key], `Saved: “${title}” is your “${item.inApp.title}”.`);
  }
  return ssAnswer(doc => { ssSameKey(doc, title); delete doc.same[title]; doc.different.push(title); },
    `Scan answer: "${title}" is a different book`, [key],
    andImport ? `Saved, and “${title}” imported as a new book.` : `Saved: “${title}” is a different book; the next scan lists it as new.`,
    andImport ? () => ssImportRecords([item]) : null);
}

// A pick from the picker: a library record ({id}) for a scanned row, or a
// scanned row ({key}) for a missing one.
function chooseServerScan(choice) {
  const st = _serverScan;
  const item = st && st.pick && st.items.find(i => i.key === st.pick.key);
  if (!item || st.busy) return;
  if (choice.id != null) {
    const media = item.kind === 'newMedia';
    const rec = (media ? mediaLibrary : books).find(x => String(x.id) === String(choice.id));
    if (!rec) return;
    const title = item.rec.title;
    return ssAnswer(doc => { ssSameKey(doc, title); (media ? doc.sameMedia : doc.same)[title] = rec.id; },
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

function dismissServerScan(key) {
  if (!_serverScan) return;
  hideServerScanItems([key]);
  _serverScan.pick = null;
  paintServerScan();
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
    const fresh = bookItems.map(i => reviveIfDeleted('books', normalizeBook({ ...i.rec }))).filter(b => !have.has(b.id));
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
