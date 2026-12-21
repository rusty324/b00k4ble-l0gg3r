// link-pills.js — links as pills, like the genre pills. A form with a
// `<prefix>-links-pills` box (the book form's "Where I own this", prefix 'f';
// the wishlist form's "Links", prefix 'wl') shows each
// link as a pill labelled by its service ("Audible", "Kindle"); the box
// above takes a link — typed, pasted, or from the Paste link button — and
// turns it into a pill the moment it is entered, emptying itself. Tap a pill
// once and it shows ×; tap it again and the link is removed (from the book,
// when it is saved). The movie and game forms still use the one-per-line text box
// (core.js readLinksField, setLinksField, previewLinks, pasteLink dispatch
// here for a form that has pills).

const _linkPills = {};     // prefix -> [url…]
const _armedLink = {};     // prefix -> the one pill showing its ×

const linkPillMode = prefix => !!document.getElementById(`${prefix}-links-pills`);

function setLinkPills(prefix, links) {
  _linkPills[prefix] = normalizeLinks(links);
  _armedLink[prefix] = undefined;
  const input = document.getElementById(`${prefix}-links-input`);
  if (input) input.value = '';
  renderLinkPills(prefix);
}

// Saving counts what is still typed in the box, as pressing Enter would have.
// (Leaving the box does not file it: a pill appearing then would move the Save
// button out from under the tap that caused it.)
function linkPillsForSave(prefix) {
  commitLinkInput(prefix, true);
  return [...(_linkPills[prefix] || [])];
}

// Adds a link (already a usable URL); false if it was there.
function addLinkPill(prefix, url) {
  const list = _linkPills[prefix] || (_linkPills[prefix] = []);
  if (list.includes(url)) return false;
  list.push(url);
  renderLinkPills(prefix);
  return true;
}

// A pill's label: the service, and — only when two pills would read the same
// — enough of the address to tell them apart.
function linkPillLabel(url, all) {
  const name = linkServiceName(url);
  const same = all.filter(u => linkServiceName(u) === name);
  if (same.length < 2) return isWebLink(url) ? name : `${name} app`;
  let tail = '';
  try { const u = new URL(url); tail = (u.pathname.split('/').filter(Boolean).pop() || u.search.replace(/^\?/, '') || u.host); } catch { tail = url; }
  return `${isWebLink(url) ? name : `${name} app`} · ${tail.length > 14 ? tail.slice(0, 13) + '…' : tail}`;
}

function renderLinkPills(prefix) {
  const box = document.getElementById(`${prefix}-links-pills`);
  if (!box) return;
  const list = _linkPills[prefix] || [], armed = _armedLink[prefix];
  box.innerHTML = list.map(url => {
    const label = linkPillLabel(url, list);
    return `<button type="button" class="genre-pill link-pill${isWebLink(url) ? '' : ' link-pill-app'}${url === armed ? ' armed' : ''}"
            data-url="${esc(url)}" onclick="handleLinkPillClick('${prefix}', this)"
            title="${esc(isWebLink(url) ? url : `${url} — opens only if the app is installed`)}"
            aria-label="${url === armed ? `Remove ${esc(label)}` : esc(label)}">
      <span class="genre-pill-text">${esc(label)}</span>
      <span class="genre-pill-x" aria-hidden="true">&times;</span>
    </button>`;
  }).join('');
}

// First tap arms (shows ×); a second tap on the same pill removes the link.
function handleLinkPillClick(prefix, el) {
  const url = el.dataset.url;
  if (_armedLink[prefix] === url) {
    _linkPills[prefix] = (_linkPills[prefix] || []).filter(u => u !== url);
    _armedLink[prefix] = undefined;
  } else _armedLink[prefix] = url;
  renderLinkPills(prefix);
}

// Tapping anywhere else disarms, as the genre pills do (composedPath: the
// pill's own handler has already repainted the box when this runs).
document.addEventListener('click', e => {
  const path = e.composedPath();
  for (const prefix of Object.keys(_armedLink)) {
    if (_armedLink[prefix] === undefined) continue;
    const box = document.getElementById(`${prefix}-links-pills`);
    if (box && path.includes(box)) continue;
    _armedLink[prefix] = undefined;
    renderLinkPills(prefix);
  }
});

// Turns what is in the box into pills. A share sheet's "Watch X on YouTube:
// https://…" yields its link (firstUrlIn); one line or several. Returns how
// many were added; anything that is not a link stays in the box, with a note.
function commitLinkInput(prefix, quiet) {
  const input = document.getElementById(`${prefix}-links-input`);
  if (!input) return 0;
  const text = input.value;
  if (!text.trim()) return 0;
  const urls = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => firstUrlIn(l) || safeUrl(l)).filter(Boolean);
  if (!urls.length) {
    if (!quiet) pasteMsg(prefix, 'That is not a usable link.', true);
    return 0;
  }
  let added = 0, dup = 0;
  urls.forEach(u => { if (addLinkPill(prefix, u)) added++; else dup++; });
  input.value = '';
  if (!quiet) pasteMsg(prefix, added ? `Added ${linkServiceName(urls[0])}.` : `That ${linkServiceName(urls[0])} link is already here.`, false);
  return added;
}

function linkPillKey(e, prefix) {
  if (e.key === 'Enter') { e.preventDefault(); commitLinkInput(prefix); }
}

// A pasted link becomes a pill at once, with no Enter. Pasted text that is
// not a link is left to paste normally.
function linkPillPaste(e, prefix) {
  const text = (e.clipboardData || window.clipboardData)?.getData('text') || '';
  if (!text.trim() || !(firstUrlIn(text) || safeUrl(text.trim()))) return;
  e.preventDefault();
  const input = document.getElementById(`${prefix}-links-input`);
  input.value = text;
  commitLinkInput(prefix);
}
