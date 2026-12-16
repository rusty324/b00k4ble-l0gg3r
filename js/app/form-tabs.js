// form-tabs.js — the Add/Edit forms for books, Movies & TV and games, in
// tabs: Details, Copies, Status, More — and All, the whole form on one page
// as it was. The forms' markup is unchanged; each form group is given a tab
// here by the fields it holds, and a group in another tab is hidden.
//
// Each form opens on Details. Choosing All is remembered (all three forms),
// until another tab is chosen. A save that stops on a field in another tab
// — no title, no copy, a duplicate warning — switches to that tab.

const FORM_TABS = [['details', 'Details'], ['copies', 'Copies'], ['status', 'Status'], ['more', 'More'], ['all', 'All']];

// modal id -> { tab: [selectors of fields whose group belongs to it] }. A
// group matching none is in More.
const FORM_TAB_FIELDS = {
  modal: {
    details: ['#olSearchGroup', '#f-title', '#f-subtitle', '#f-author', '#f-series', '#f-year', '#f-genre', '#f-stories'],
    copies:  ['#fmt-physical', '#fmt-error', '#f-copies', '.copies-group'],
    status:  ['[name="status"]', '#f-finished-group', '#f-finished', '.star-btn'],
  },
  mediaModal: {
    details: ['#tmdbSearchGroup', '#m-title', '[name="m-type"]', '#m-year', '#m-series', '#m-genre'],
    copies:  ['.copies-group', '#m-copies', '#m-seasons-group'],
    status:  ['[name="m-status"]', '.star-btn'],
  },
  gameModal: {
    details: ['#g-links', '#g-title', '#g-year', '#g-series', '#g-genre'],
    copies:  ['.copies-group', '#g-copies', '#g-dlc'],
    status:  ['[name="g-status"]', '.star-btn'],
  },
};

const formTabsAll = () => { try { return localStorage.getItem('formTabsAll') === '1'; } catch { return false; } };

function formTabOf(modalId, group) {
  const fields = FORM_TAB_FIELDS[modalId];
  for (const tab of ['details', 'copies', 'status']) {
    if (fields[tab].some(sel => group.matches(sel) || group.querySelector(sel))) return tab;
  }
  return 'more';
}

function setupFormTabs(modalId) {
  const backdrop = document.getElementById(modalId);
  const modal = backdrop?.querySelector('.modal');
  if (!modal || modal.querySelector('.form-tabs')) return;
  const groups = [...modal.children].filter(el => el.classList.contains('form-group'));
  groups.forEach(g => { g.dataset.formTab = formTabOf(modalId, g); });
  const bar = document.createElement('div');
  bar.className = 'form-tabs';
  bar.setAttribute('role', 'tablist');
  bar.innerHTML = FORM_TABS.map(([k, label]) =>
    `<button type="button" role="tab" class="form-tab" data-tab="${k}" aria-selected="false">${label}</button>`).join('');
  bar.addEventListener('click', e => {
    const b = e.target.closest('.form-tab');
    if (!b) return;
    try { localStorage.setItem('formTabsAll', b.dataset.tab === 'all' ? '1' : '0'); } catch { /* private mode: not remembered */ }
    showFormTab(modalId, b.dataset.tab);
  });
  const title = modal.querySelector('.modal-title');
  title.after(bar);
  // Every opening starts on Details (or All, if that was chosen).
  new MutationObserver(() => {
    if (backdrop.classList.contains('open') && !backdrop.dataset.tabsOpen) {
      backdrop.dataset.tabsOpen = '1';
      showFormTab(modalId, formTabsAll() ? 'all' : 'details');
    } else if (!backdrop.classList.contains('open')) delete backdrop.dataset.tabsOpen;
  }).observe(backdrop, { attributes: true, attributeFilter: ['class'] });
  showFormTab(modalId, formTabsAll() ? 'all' : 'details');
}

function showFormTab(modalId, tab) {
  const modal = document.getElementById(modalId)?.querySelector('.modal');
  if (!modal) return;
  modal.dataset.formTabShown = tab;
  modal.querySelectorAll(':scope > .form-group[data-form-tab]').forEach(g => {
    g.classList.toggle('form-tab-hidden', tab !== 'all' && g.dataset.formTab !== tab);
  });
  modal.querySelectorAll('.form-tab').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  modal.scrollTop = 0;
}

// The tab holding an element (its form group's), or null.
function formTabFor(el) {
  return el?.closest?.('.form-group[data-form-tab]')?.dataset.formTab || null;
}

// After a Save that left the form open: show the tab with what stopped it.
document.addEventListener('click', e => {
  const btn = e.target.closest?.('#modal .modal-footer .btn-primary, #mediaModal .modal-footer .btn-primary, #gameModal .modal-footer .btn-primary, .dup-note button');
  if (!btn) return;
  const backdrop = btn.closest('.modal-backdrop');
  setTimeout(() => {
    if (!backdrop.classList.contains('open')) return;
    const modal = backdrop.querySelector('.modal');
    if (modal.dataset.formTabShown === 'all') return;
    const shown = el => el && el.style.display !== 'none' && !el.hidden;
    const title = modal.querySelector('#f-title, #m-title, #g-title');
    const problem = [...modal.querySelectorAll('.hint-error, #fmt-error, .dup-note')].find(shown)
      || (title && !title.value.trim() ? title : null);
    const tab = formTabFor(problem);
    if (tab && tab !== modal.dataset.formTabShown) {
      showFormTab(backdrop.id, tab);
      (problem.matches('input') ? problem : problem.closest('.form-group'))?.scrollIntoView?.({ block: 'center' });
      if (problem === title) title.focus();
    }
  }, 0);
});

['modal', 'mediaModal', 'gameModal'].forEach(setupFormTabs);
