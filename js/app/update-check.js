// update-check.js — "A new version is available". A page left open (an iPhone
// home-screen app can sit in memory for days) keeps running the code it loaded
// with, however many times the site has been updated since. So: fingerprint
// the app's own files when the page loads, look again whenever it comes back
// to the foreground (and every half hour while open), and offer a reload when
// anything differs. No version number to remember to bump — any change to
// any file counts. Requests ask the server each time (no-cache), which is a
// cheap 304 when nothing changed; offline, a check just does nothing.
const UPDATE_EVERY_MS = 30 * 60 * 1000, UPDATE_MIN_GAP_MS = 60 * 1000;
let _updateBase = null, _updateLast = 0, _updateShown = false;

function appFileUrls() {
  const same = u => { try { const x = new URL(u, location.href); return x.origin === location.origin ? x.href.split('#')[0] : null; } catch { return null; } };
  const files = [location.href.split('#')[0].split('?')[0],
    ...[...document.querySelectorAll('script[src]')].map(s => same(s.src)),
    ...[...document.querySelectorAll('link[rel="stylesheet"][href]')].map(l => same(l.href))];
  return [...new Set(files.filter(Boolean))];
}

// FNV-1a over every file's text, in a fixed order.
async function appFingerprint() {
  const texts = await Promise.all(appFileUrls().map(async u => {
    const r = await fetch(u, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`${r.status} ${u}`);
    return `${u}\n${await r.text()}`;
  }));
  let h = 0x811c9dc5;
  for (const t of texts) for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16);
}

async function checkForUpdate(force = false) {
  if (_updateShown || (!force && Date.now() - _updateLast < UPDATE_MIN_GAP_MS)) return false;
  _updateLast = Date.now();
  try {
    const now = await appFingerprint();
    if (_updateBase === null) { _updateBase = now; return false; }
    if (now !== _updateBase) { showUpdateBanner(); return true; }
  } catch { /* offline or a file mid-deploy: try again next time */ }
  return false;
}

function showUpdateBanner() {
  if (_updateShown) return;
  _updateShown = true;
  const bar = document.createElement('div');
  bar.id = 'updateBanner';
  bar.setAttribute('role', 'status');
  bar.innerHTML = `<span>A new version of the app is available.</span>
    <button type="button" class="btn btn-sm btn-primary" onclick="location.reload()">Reload</button>
    <button type="button" class="update-dismiss" aria-label="Not now" onclick="this.parentElement.remove()">✕</button>`;
  document.body.appendChild(bar);
}

window.addEventListener('load', () => {
  if (!/^https?:$/.test(location.protocol)) return;
  checkForUpdate(true);   // the baseline
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(); });
  window.addEventListener('pageshow', e => { if (e.persisted) checkForUpdate(); });
  setInterval(() => checkForUpdate(), UPDATE_EVERY_MS);
});
