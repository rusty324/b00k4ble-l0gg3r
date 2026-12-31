// anthology.js — a book that collects stories. The book form's Stories
// section lists them in contents order: each a title, an author when it is
// not the book's own (an anthology of many hands), and the series it belongs
// to with its place in it ("Cosmere #3.5") — so one anthology can hold
// stories from several points in a series, or from several series.
//
// The record model is in core.js (normalizeStories); this is the form, and
// the readers that show stories elsewhere: the detail sheet, and the Series
// view, which lists the stories of a series that live in anthologies.
//
// Rows: _stories = [{ title, author, name, number, book, read }], name/number
// being the two halves of the story's series, book/read its two ticks; a story
// already saved also carries `was` (its series then) and its reading-order places. A paste box takes a whole contents list.

let _stories = [];
// Whether this form has already put Anthology in the book's genres. Once per
// opening, and never for a book that came in with stories: a pill the user
// took off stays off when they add another story.
let _anthologyTagged = false;

function setStories(stories) {
  _stories = (stories || []).map(st => {
    const sp = splitSeries(st.series);
    return { title: st.title || '', author: st.author || '', name: sp.name, number: sp.number, book: !!st.book, read: !!st.read,
      was: sp.name, chronoOrder: st.chronoOrder, customOrder: st.customOrder, customOrders: st.customOrders };
  });
  _anthologyTagged = _stories.length > 0;
  const box = document.getElementById('f-stories-paste');
  if (box) { box.value = ''; box.hidden = true; }
  document.getElementById('f-stories-paste-go')?.setAttribute('hidden', '');
  renderStories();
}

// Series names a story can take: the library's spelling, whether from a
// book's series or another story's.
function storySeriesSpellings() {
  return preferredSpellings([
    ...books.map(b => splitSeries(b.series).name),
    ...books.flatMap(b => (b.stories || []).map(st => splitSeries(st.series).name)),
    ..._stories.map(st => st.name),
  ]);
}

function storiesForSave() {
  const spell = storySeriesSpellings();
  return normalizeStories(_stories.map(st => {
    const name = spell.get(textKey(st.name)) || st.name.trim();
    // Its places in reading orders stay while it stays in the same series.
    const keep = st.was && seriesKey(st.was) === seriesKey(name);
    return { title: st.title, author: st.author, series: joinSeries(name, st.number.trim()), book: st.book, read: st.read,
      ...(keep ? { chronoOrder: st.chronoOrder, customOrder: st.customOrder, customOrders: st.customOrders } : {}) };
  }));
}

function renderStories() {
  const box = document.getElementById('f-stories');
  if (!box) return;
  const bookAuthor = (document.getElementById('f-author')?.value || '').trim();
  document.getElementById('f-stories-count').textContent = _stories.length ? `${_stories.length} stor${_stories.length === 1 ? 'y' : 'ies'}` : '';
  box.innerHTML = _stories.map((st, i) => `<div class="story-row" data-story="${i}" role="group" aria-label="Story ${i + 1}">
      <div class="story-head">
        <span class="copy-n">${i + 1}</span>
        <span class="story-moves">
          <button type="button" class="btn btn-sm" onclick="moveStory(${i}, -1)" ${i === 0 ? 'disabled' : ''} aria-label="Move story ${i + 1} up">↑</button>
          <button type="button" class="btn btn-sm" onclick="moveStory(${i}, 1)" ${i === _stories.length - 1 ? 'disabled' : ''} aria-label="Move story ${i + 1} down">↓</button>
          <button type="button" class="btn btn-sm" aria-label="Remove story ${i + 1}" onclick="removeStory(${i})">&times;</button>
        </span>
      </div>
      <input type="text" class="plain" data-field="title" placeholder="Story title" autocomplete="off" maxlength="200"
             value="${esc(st.title)}" oninput="setStoryField(${i}, 'title', this.value)" aria-label="Title of story ${i + 1}">
      <input type="text" class="plain" data-field="author" list="dl-story-authors" autocomplete="off" maxlength="200"
             placeholder="${bookAuthor ? `Author, if not ${esc(bookAuthor)}` : 'Author'}"
             value="${esc(st.author)}" oninput="setStoryField(${i}, 'author', this.value)" aria-label="Author of story ${i + 1}">
      <div class="story-series">
        <input type="text" class="plain" data-field="name" list="dl-story-series" autocomplete="off" maxlength="200" placeholder="Series"
               value="${esc(st.name)}" oninput="setStoryField(${i}, 'name', this.value)" aria-label="Series of story ${i + 1}">
        <input type="text" class="plain series-num" data-field="number" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" maxlength="12" placeholder="#"
               value="${esc(st.number)}" oninput="setStoryField(${i}, 'number', this.value)" aria-label="Number of story ${i + 1} in its series">
      </div>
      <div class="story-flags">
        <button type="button" class="radio-btn${st.book ? ' active' : ''}" data-field="book" aria-pressed="${!!st.book}" onclick="toggleStoryFlag(${i}, 'book')"
          title="A whole novel, not a short story: it counts as owned in its series">A whole book</button>
        <button type="button" class="radio-btn${st.read ? ' active' : ''}" data-field="read" aria-pressed="${!!st.read}" onclick="toggleStoryFlag(${i}, 'read')">Read</button>
      </div>
    </div>`).join('');
  fillDatalist('dl-story-series', [...storySeriesSpellings().values()]);
  fillDatalist('dl-story-authors', [...new Set([...books.flatMap(b => [b.author, ...(b.stories || []).map(st => st.author)]),
    ..._stories.map(st => st.author)].flatMap(a => String(a || '').split(/\s*,\s*/)).filter(Boolean))]);
}

function setStoryField(i, field, value) { if (_stories[i]) _stories[i][field] = value; }

function toggleStoryFlag(i, field) {
  if (!_stories[i]) return;
  _stories[i][field] = !_stories[i][field];
  renderStories();
  document.querySelector(`#f-stories [data-story="${i}"] [data-field="${field}"]`)?.focus();
}

// The series a new story starts in: the book's own, as the form has it now —
// its sub-series when it names one (so a Horus Heresy omnibus filed under
// Warhammer 40,000 gives its stories The Horus Heresy), else its series.
// The number is left for the story's own place. Typing over it, or clearing
// it, is how a story says otherwise.
function parentStorySeries() {
  const val = id => splitSeries(document.getElementById(id)?.value || '').name.trim();
  return val('f-subseries') || val('f-series');
}

// The first story added to a book gives it the genre Anthology, as a pill the
// user can see and take off before saving (in the library's own spelling, if
// it has one; nothing if the book already has it).
function tagAnthology() {
  if (_anthologyTagged) return;
  _anthologyTagged = true;
  addGenreValues('f-genre', ['Anthology']);
}

function addStory() {
  _stories.push({ title: '', author: '', name: parentStorySeries(), number: '', book: false, read: false });
  tagAnthology();
  renderStories();
  document.querySelector(`#f-stories [data-story="${_stories.length - 1}"] [data-field="title"]`)?.focus();
}

function removeStory(i) { _stories.splice(i, 1); renderStories(); }

function moveStory(i, by) {
  const j = i + by;
  if (j < 0 || j >= _stories.length) return;
  [_stories[i], _stories[j]] = [_stories[j], _stories[i]];
  renderStories();
  document.querySelector(`#f-stories [data-story="${j}"] .story-moves button:nth-child(${by < 0 ? 1 : 2})`)?.focus();
}

// ── Paste a contents list: one story per line, "Title | Author | Series #N"
// (the author and series optional; a tab does as well as a bar). A line
// "Title | | Series #N" leaves the author out; a line with no series takes
// the book's, as an added story does. ──
function parseStoryLines(text) {
  const parent = parentStorySeries();
  return String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(line => {
    const [title = '', author = '', series = ''] = line.split(/\s*[|\t]\s*/);
    const sp = series.trim() ? splitSeries(series) : { name: parent, number: '' };
    return { title: title.trim(), author: author.trim(), name: sp.name, number: sp.number, book: false, read: false };
  }).filter(st => st.title);
}

function toggleStoriesPaste() {
  const box = document.getElementById('f-stories-paste'), go = document.getElementById('f-stories-paste-go');
  box.hidden = !box.hidden;
  go.toggleAttribute('hidden', box.hidden);
  if (!box.hidden) box.focus();
}

function addPastedStories() {
  const box = document.getElementById('f-stories-paste');
  const rows = parseStoryLines(box.value);
  if (!rows.length) { box.focus(); return; }
  _stories.push(...rows);
  tagAnthology();
  box.value = ''; box.hidden = true;
  document.getElementById('f-stories-paste-go').setAttribute('hidden', '');
  renderStories();
}

// ── Reading them elsewhere ────────────────────────────────────────────
// A book's stories for a detail sheet: title, then the author (when it is
// not the book's own) and the series with its place in it.
function storiesHtml(b) {
  const own = textKey(b.author || '');
  const items = (b.stories || []).map((st, i) => {
    const bits = [];
    if (st.author && textKey(st.author) !== own) bits.push(esc(st.author));
    if (st.series) bits.push(`<span class="story-series-tag">${esc(st.series)}</span>`);
    if (st.book) bits.push('whole book');
    return `<li><span class="story-title">${esc(st.title)}</span>${bits.length ? ` <span class="story-meta">${bits.join(' · ')}</span>` : ''}
      <button type="button" class="story-read${st.read ? ' on' : ''}" role="switch" aria-checked="${st.read ? 'true' : 'false'}" aria-label="Read: ${esc(st.title)}"
        onclick="toggleStoryRead(${b.id}, ${i})">${st.read ? '✓ Read' : 'Not read'}</button></li>`;
  });
  return items.length ? `<ol class="story-list">${items.join('')}</ol>` : '';
}

// Marks one story of a book read, or not, from its detail sheet — and keeps
// the sheet open, repainted.
function toggleStoryRead(id, i) {
  const b = books.find(x => x.id === id);
  if (!b || !(b.stories || [])[i]) return;
  const stories = b.stories.map((st, j) => {
    if (j !== i) return st;
    const { read, ...rest } = st;
    return read ? rest : { ...rest, read: true };
  });
  books = books.map(x => x.id === id ? normalizeBook({ ...x, stories }) : x);
  save();
  renderPage();
  openDetail('books', id);
}

// "3 stories · 1 read" for a card.
function storiesLine(b) {
  const n = (b.stories || []).length, read = (b.stories || []).filter(st => st.read).length;
  return `Anthology · ${n} stor${n === 1 ? 'y' : 'ies'}${read ? ` · ${read} read` : ''}`;
}

// "Series stories in anthologies": other stories in this book's series that
// live in anthologies, for a book's detail sheet — each opens that anthology.
function anthologiesOfBook(b) {
  const sp = splitSeries(b.series);
  if (!sp.name) return '';
  const sub = seriesKey(splitSeries(b.subseries).name);
  const hits = storiesOfSeries(seriesKey(sp.name)).filter(h => h.book.id !== b.id && (!h.sub || h.sub === sub));
  return hits.map(h => `<button type="button" class="set-link" data-detail="books:${h.book.id}">${esc(h.story.title)}${h.number ? ` (#${esc(h.number)})` : ''}</button>
    <span class="muted">in ${esc(h.book.title)}</span>`).join('<br>');
}

// The Series view's list of a series's stories that live in anthologies.
function seriesStoriesHtml(key) {
  const hits = storiesOfSeries(key);
  if (!hits.length) return '';
  return `<div class="series-vols-head"><span>${hits.length} stor${hits.length === 1 ? 'y' : 'ies'} in anthologies</span></div>
    <div class="vol-chips">${hits.map(h => {
      const n = splitSeries(h.story.series).number;
      return `<button type="button" class="vol-chip vol-other" data-detail="books:${h.book.id}" title="in ${esc(h.book.title)}">
        ${n ? `<strong>#${esc(n)}</strong>` : ''}${esc(h.story.title)}${h.story.read ? ' ✓' : ''} <span class="muted">· ${esc(h.book.title)}</span></button>`;
    }).join('')}</div>`;
}

// The author field being edited changes the stories' placeholder.
document.addEventListener('input', e => {
  if (e.target?.id === 'f-author' && _stories.length) {
    const ph = (e.target.value || '').trim();
    document.querySelectorAll('#f-stories [data-field="author"]').forEach(el => { el.placeholder = ph ? `Author, if not ${ph}` : 'Author'; });
  }
});
