// Liste ouverte de tous les <select> de la fenêtre, version réduite de
// admin/js/components/select-menu.js (console Klixa). Le <select> natif garde la valeur, le focus
// et l'événement `change` ; seule son ouverture est interceptée, car la liste de Windows ne
// s'habille pas.
const OPEN_KEYS = new Set([' ', 'Enter', 'ArrowDown', 'ArrowUp', 'F4']);
const GAP = 6;
const MARGIN = 8;
const MAX_HEIGHT = 430;
const TYPEAHEAD_MS = 800;

let current = null; // une seule liste ouverte à la fois
let menuId = 0;

function closeMenu() {
  current?.();
  current = null;
}

function commit(select, option) {
  // Options refaites pendant que la liste était ouverte : le choix ne correspond plus à rien.
  if (option.closest('select') !== select || option.selected) return;
  option.selected = true;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

function createRow(option, id) {
  const row = document.createElement('div');
  row.id = id;
  row.className = 'select-menu-option';
  row.setAttribute('role', 'option');
  row.setAttribute('aria-selected', String(option.selected));
  row.textContent = option.label;
  row.title = option.label;
  return row;
}

function openMenu(select) {
  closeMenu();
  const options = [...select.options].filter((option) => !option.disabled);
  if (!options.length) return;
  menuId += 1;
  const menu = document.createElement('div');
  menu.className = 'select-menu';
  menu.tabIndex = -1;
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('aria-label', select.labels?.[0]?.querySelector('span')?.textContent ?? '');
  const rows = options.map((option, index) => createRow(option, `select-menu-${menuId}-${index}`));
  menu.append(...rows);
  let active = -1;

  function setActive(index, scroll = true) {
    rows[active]?.classList.remove('is-active');
    active = Math.max(0, Math.min(rows.length - 1, index));
    rows[active].classList.add('is-active');
    menu.setAttribute('aria-activedescendant', rows[active].id);
    if (scroll) rows[active].scrollIntoView({ block: 'nearest' });
  }

  function choose(index) {
    closeMenu();
    select.focus({ preventScroll: true });
    commit(select, options[index]);
  }

  rows.forEach((row, index) => {
    row.addEventListener('click', () => choose(index));
    row.addEventListener('pointermove', () => { if (active !== index) setActive(index, false); });
  });

  function place() {
    const anchor = select.getBoundingClientRect();
    const below = window.innerHeight - anchor.bottom - GAP - MARGIN;
    const above = anchor.top - GAP - MARGIN;
    const up = below < Math.min(MAX_HEIGHT, menu.scrollHeight) && above > below;
    menu.style.maxHeight = `${Math.round(Math.min(MAX_HEIGHT, up ? above : below))}px`;
    menu.style.top = up ? 'auto' : `${Math.round(anchor.bottom + GAP)}px`;
    menu.style.bottom = up ? `${Math.round(window.innerHeight - anchor.top + GAP)}px` : 'auto';
    menu.style.left = `${Math.round(anchor.left)}px`;
    menu.style.width = `${Math.round(anchor.width)}px`;
  }

  let typed = '';
  let typedAt = 0;
  function typeAhead(key) {
    const now = Date.now();
    typed = now - typedAt > TYPEAHEAD_MS ? key : typed + key;
    typedAt = now;
    const index = options.findIndex((option) => option.label.toLowerCase().startsWith(typed.toLowerCase()));
    if (index >= 0) setActive(index);
  }

  const KEYS = {
    ArrowDown: () => setActive(active + 1),
    ArrowUp: () => setActive(active - 1),
    PageDown: () => setActive(active + 8),
    PageUp: () => setActive(active - 8),
    Home: () => setActive(0),
    End: () => setActive(rows.length - 1),
    Enter: () => choose(active),
    ' ': () => choose(active),
    Escape: () => { closeMenu(); select.focus({ preventScroll: true }); }
  };

  function onKeyDown(event) {
    event.stopPropagation();
    // Tab : la liste se ferme et le focus repart du champ.
    if (event.key === 'Tab') { KEYS.Escape(); return; }
    const action = KEYS[event.key];
    if (action) {
      event.preventDefault();
      action();
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) typeAhead(event.key);
  }
  function onPointerDown(event) {
    if (!menu.contains(event.target) && event.target !== select) closeMenu();
  }
  function onScroll(event) {
    if (!menu.contains(event.target)) closeMenu();
  }

  document.body.appendChild(menu);
  place();
  select.dataset.open = '';
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', closeMenu);
  window.addEventListener('blur', closeMenu);
  // Champ masqué, verrouillé ou rempli à nouveau sous la liste : elle se referme.
  const watch = setInterval(() => {
    if (!select.offsetParent || select.disabled || select.closest('[inert]') || !select.contains(options[0])) closeMenu();
  }, 300);
  current = () => {
    clearInterval(watch);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('pointerdown', onPointerDown, true);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', closeMenu);
    window.removeEventListener('blur', closeMenu);
    menu.remove();
    delete select.dataset.open;
  };
  menu.focus({ preventScroll: true });
  setActive(options.findIndex((option) => option.selected));
}

document.addEventListener('mousedown', (event) => {
  const select = event.target.closest?.('select');
  if (!select || event.button !== 0 || select.disabled) return;
  event.preventDefault();
  if ('open' in select.dataset) closeMenu();
  else {
    select.focus({ preventScroll: true });
    openMenu(select);
  }
});
document.addEventListener('keydown', (event) => {
  if (!event.target.matches?.('select') || !OPEN_KEYS.has(event.key)) return;
  event.preventDefault();
  openMenu(event.target);
});
