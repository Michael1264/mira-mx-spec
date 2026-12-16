/**
 * Moving the output cards over the plot (from Mira MX): drag a card by its title bar, and
 * it stays where it was dropped, at startup too. Each card's place is kept on
 * its own in this browser (CARD_STORE), like the theme, and is not one of the
 * settings: startup settings, settings files and Defaults leave it alone.
 *
 * A place is kept from the nearest corner of the plot area (a card dropped
 * at the upper right stays at the upper right when the window is resized),
 * and a card is always kept wholly inside the plot area, without changing
 * the place kept, so it goes back there when there is room again.
 * Double-clicking a card's title bar puts that card back where Mira puts it;
 * resetAll() puts every card back. Cards in the sidebar are not moved.
 */

export const CARD_STORE = 'mira-spec-card-places';

const SIDES = { h: ['l', 'r'], v: ['t', 'b'] };

/** Whether a stored place is well formed: {h: 'l'|'r', x ≥ 0, v: 't'|'b', y ≥ 0}. */
export function validPlace(p) {
  return !!p && typeof p === 'object' && SIDES.h.includes(p.h) && SIDES.v.includes(p.v)
    && Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= 0 && p.y >= 0 && p.x < 1e5 && p.y < 1e5;
}

/**
 * The place of a card's box ({l, t, w, h}, in the plot area's pixels) in an
 * plot area of size {w, h}: from the nearer side across and the nearer side
 * up and down (the card's center decides).
 */
export function anchorOf(box, area) {
  const h = box.l + box.w / 2 <= area.w / 2 ? 'l' : 'r';
  const v = box.t + box.h / 2 <= area.h / 2 ? 't' : 'b';
  const x = Math.max(0, Math.round(h === 'l' ? box.l : area.w - box.l - box.w));
  const y = Math.max(0, Math.round(v === 't' ? box.t : area.h - box.t - box.h));
  return { h, x, v, y };
}

/**
 * Where a card of size {w, h} with place p goes in an plot area of size
 * {w, h}: its left and top, kept wholly inside (at the left or top when it is
 * larger than the area).
 */
export function boxOf(p, size, area) {
  const clamp = (v, max) => Math.max(0, Math.min(v, Math.max(0, max)));
  const l = p.h === 'l' ? p.x : area.w - p.x - size.w;
  const t = p.v === 't' ? p.y : area.h - p.y - size.h;
  return { l: clamp(l, area.w - size.w), t: clamp(t, area.h - size.h) };
}

/** The places kept: card name → place, the malformed ones left out. */
export function readPlaces(storage) {
  let raw = null;
  try { raw = storage?.getItem(CARD_STORE); } catch { return {}; }
  if (!raw) return {};
  let o;
  try { o = JSON.parse(raw); } catch { return {}; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return {};
  const out = {};
  for (const [k, p] of Object.entries(o)) if (validPlace(p)) out[k] = { h: p.h, x: p.x, v: p.v, y: p.y };
  return out;
}

function writePlaces(storage, places) {
  try {
    if (Object.keys(places).length) storage?.setItem(CARD_STORE, JSON.stringify(places));
    else storage?.removeItem(CARD_STORE);
  } catch { /* storage unavailable: kept until Mira is closed */ }
}

/** Clicks on these, in a title bar, are theirs: they don't move the card. */
const CONTROLS = 'button, select, input, textarea, a, label, [role="button"], [contenteditable="true"]';
const DRAG_TIP = 'Drag to move this card; double-click to put it back';

/**
 * @param {{viewport: HTMLElement, storage?: Storage|null, onChange?: () => void}} o
 *   onChange: after a card is moved or put back (to place the other cards again)
 */
export function initCardMover({ viewport, storage = null, onChange = () => {} }) {
  const places = readPlaces(storage);
  /** card name → {card, heads, onReset} */
  const cards = new Map();
  const nameOf = new WeakMap();

  const inSidebar = (card) => card.classList.contains('in-sidebar') || card.classList.contains('docked') || card.parentElement !== viewport;
  const area = () => ({ w: viewport.clientWidth, h: viewport.clientHeight });

  function clearStyle(card) {
    card.style.left = card.style.right = card.style.top = card.style.bottom = card.style.transform = '';
    card.classList.remove('card-moved');
  }

  /** Put a card where its place says (kept inside the plot area), or leave it to Mira's own placing. */
  function apply(name) {
    const c = cards.get(name);
    if (!c) return;
    const { card } = c;
    const p = places[name];
    if (!p || inSidebar(card)) {
      if (card.classList.contains('card-moved')) { clearStyle(card); c.onReset?.(); }
      return;
    }
    card.classList.add('card-moved');
    card.style.transform = 'none';
    const size = { w: card.offsetWidth, h: card.offsetHeight };
    // Hidden (no size yet): the place as kept; kept inside once it shows (the size observer)
    const a = area();
    const b = size.w && a.w ? boxOf(p, size, a) : null;
    const x = b ? (p.h === 'l' ? b.l : a.w - b.l - size.w) : p.x;
    const y = b ? (p.v === 't' ? b.t : a.h - b.t - size.h) : p.y;
    const px = (v) => `${Math.round(v)}px`;
    if (p.h === 'l') { card.style.left = px(x); card.style.right = 'auto'; } else { card.style.right = px(x); card.style.left = 'auto'; }
    if (p.v === 't') { card.style.top = px(y); card.style.bottom = 'auto'; } else { card.style.bottom = px(y); card.style.top = 'auto'; }
  }

  const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => {
    for (const e of entries) {
      if (e.target === viewport) { for (const n of cards.keys()) if (places[n]) apply(n); } else {
        const n = nameOf.get(e.target);
        if (n && places[n]) apply(n);
      }
    }
  }) : null;
  sizes?.observe(viewport);

  function headOf(c, target) {
    if (!(target instanceof Element) || target.closest(CONTROLS)) return null;
    for (const sel of c.heads) {
      if (sel === ':scope') return c.card;
      const h = target.closest(sel);
      if (h && c.card.contains(h)) return h;
    }
    return null;
  }

  /**
   * Let a card be moved.
   * @param {HTMLElement} card
   * @param {string} name  its name in the places kept
   * @param {{heads?: string[], onReset?: () => void}} [o]
   *   heads: what it is dragged by (selectors in the card; ':scope' for the whole card);
   *   onReset: Mira places it again (after it is put back)
   */
  function attach(card, name, { heads = ['.region-head', '.kwplot-head'], onReset } = {}) {
    if (!card || nameOf.has(card)) return;
    const c = { card, heads, onReset };
    cards.set(name, c);
    nameOf.set(card, name);
    card.classList.add('card-movable');
    const markHeads = () => {
      const hs = heads.includes(':scope') ? [card] : heads.flatMap((s) => [...card.querySelectorAll(s)]);
      for (const h of hs) { h.classList.add('card-drag-head'); if (!h.title) h.title = DRAG_TIP; }
    };
    markHeads();
    card.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || inSidebar(card)) return;
      const head = headOf(c, e.target);
      if (!head) return;
      const vp = viewport.getBoundingClientRect(), r = card.getBoundingClientRect();
      const dx = e.clientX - r.left, dy = e.clientY - r.top, x0 = e.clientX, y0 = e.clientY;
      let moving = false;
      try { head.setPointerCapture(e.pointerId); } catch { /* the pointer is gone */ }
      const move = (ev) => {
        if (!moving) {
          if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return; // a click, not a drag
          moving = true;
          card.classList.add('card-moved', 'card-dragging');
          card.style.transform = 'none'; card.style.right = card.style.bottom = 'auto';
        }
        const a = area();
        const l = Math.max(0, Math.min(ev.clientX - vp.left - dx, a.w - r.width));
        const t = Math.max(0, Math.min(ev.clientY - vp.top - dy, a.h - r.height));
        card.style.left = `${Math.round(l)}px`; card.style.top = `${Math.round(t)}px`;
      };
      const up = () => {
        head.removeEventListener('pointermove', move); head.removeEventListener('pointerup', up); head.removeEventListener('pointercancel', up);
        card.classList.remove('card-dragging');
        if (!moving) return;
        const b = card.getBoundingClientRect(), v = viewport.getBoundingClientRect();
        places[name] = anchorOf({ l: b.left - v.left, t: b.top - v.top, w: b.width, h: b.height }, area());
        writePlaces(storage, places);
        apply(name);
        onChange();
      };
      e.preventDefault();
      head.addEventListener('pointermove', move); head.addEventListener('pointerup', up); head.addEventListener('pointercancel', up);
    });
    card.addEventListener('dblclick', (e) => {
      if (inSidebar(card) || !headOf(c, e.target)) return;
      reset(name);
    });
    sizes?.observe(card);
    apply(name);
  }

  /** Put one card back where Mira puts it. */
  function reset(name) {
    if (!(name in places)) return;
    delete places[name];
    writePlaces(storage, places);
    apply(name);
    onChange();
  }

  return {
    attach,
    apply,
    reset,
    /** Put every card back; returns how many were moved. */
    resetAll() {
      const names = Object.keys(places);
      for (const n of names) delete places[n];
      writePlaces(storage, places);
      for (const n of names) apply(n);
      if (names.length) onChange();
      return names.length;
    },
    /** How many cards have a place of their own. */
    count: () => Object.keys(places).length,
    /** Whether a card has a place of its own (Mira does not place it). */
    isMoved: (name) => name in places,
  };
}
