/**
 * Movable windows: drag any of Mira's windows (the <dialog class="header-dialog">
 * elements) by its title bar, so the image behind it can be seen — the sources
 * marked by Source detection, the stars PSF photometry fitted, and so on.
 * Double-click the title bar to put the window back in the middle. A moved
 * window keeps its place while Mira is open (and is kept on the screen when
 * the browser window shrinks), and its backdrop lightens so the image shows.
 *
 * Windows open centered in the space below the toolbar (its height, which grows
 * when the toolbar wraps onto a second row, is kept in --toolbar-h), so a new
 * window never covers the toolbar's buttons.
 *
 * Floating windows (`data-floating`: Source detection, PSF photometry,
 * Photometric reduction, Image calibration, Image quality, Spectrum and moments) open without blocking the rest of
 * Mira: the image can be panned, zoomed and clicked, and the sidebar used,
 * while they stay open. Their panels open them with showModal() like the
 * others; for a floating window that call opens it modelessly instead (see
 * makeFloating). Esc closes a floating window while the focus is in it (after
 * a cancelable 'cancel' event, as a modal window gets), and clicking one
 * brings it in front of the others.
 */

let topZ = 200; // floating windows stack above the image's cards

const KEEP_VISIBLE = 160; // CSS px of the title bar that always stay on the screen (Esc still closes a window moved far off)

/** A new left/top that keeps at least part of the title bar on the screen. */
export function clampPosition(left, top, width, headHeight, viewW, viewH, keep = KEEP_VISIBLE) {
  const minLeft = Math.min(0, keep - width), maxLeft = Math.max(0, viewW - keep);
  const maxTop = Math.max(0, viewH - Math.max(24, headHeight));
  return {
    left: Math.round(Math.min(maxLeft, Math.max(minLeft, left))),
    top: Math.round(Math.min(maxTop, Math.max(0, top))),
  };
}

const INTERACTIVE = 'button, input, select, textarea, a, label, [contenteditable], [role="button"]';

/** Make one dialog movable by its .dialog-head. */
export function makeMovable(dlg) {
  const head = dlg.querySelector(':scope > .dialog-head');
  if (!head || dlg.dataset.movable) return;
  dlg.dataset.movable = '1';
  head.classList.add('dialog-drag');
  if (!head.title) head.title = 'Drag to move this window; double-click to center it';

  const place = (left, top) => {
    const r = dlg.getBoundingClientRect();
    const p = clampPosition(left, top, r.width, head.getBoundingClientRect().height, window.innerWidth, window.innerHeight);
    dlg.style.margin = '0';
    dlg.style.inset = 'auto';
    dlg.style.left = `${p.left}px`;
    dlg.style.top = `${p.top}px`;
    dlg.classList.add('moved');
  };
  const center = () => {
    for (const k of ['margin', 'inset', 'left', 'top']) dlg.style.removeProperty(k);
    dlg.classList.remove('moved');
  };

  let drag = null;
  head.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest(INTERACTIVE)) return;
    const r = dlg.getBoundingClientRect();
    drag = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top };
    head.setPointerCapture(e.pointerId);
    head.classList.add('dragging');
    e.preventDefault();
  });
  head.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    place(e.clientX - drag.dx, e.clientY - drag.dy);
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    head.classList.remove('dragging');
    try { head.releasePointerCapture(e.pointerId); } catch { /* already released */ }
  };
  head.addEventListener('pointerup', end);
  head.addEventListener('pointercancel', end);
  head.addEventListener('dblclick', (e) => { if (!e.target.closest(INTERACTIVE)) center(); });

  // keep a moved window on the screen when the browser window changes size
  window.addEventListener('resize', () => {
    if (!dlg.classList.contains('moved') || !dlg.open) return;
    const r = dlg.getBoundingClientRect();
    place(r.left, r.top);
  });
  // …and when it opens again after the browser window changed while it was closed
  new MutationObserver(() => {
    if (dlg.open && dlg.classList.contains('moved')) {
      const r = dlg.getBoundingClientRect();
      place(r.left, r.top);
    }
  }).observe(dlg, { attributes: true, attributeFilter: ['open'] });
}

/** Open a window without blocking the rest of the page, in front of the other floating ones. */
function makeFloating(dlg) {
  const raise = () => { if (Number(dlg.style.zIndex || 0) !== topZ) dlg.style.zIndex = String(++topZ); };
  // The panels call showModal(); a floating window opens modelessly instead
  dlg.showModal = () => { if (!dlg.open) dlg.show(); raise(); };
  dlg.addEventListener('pointerdown', raise, true);
  dlg.addEventListener('focusin', raise);
  dlg.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || !dlg.open) return;
    e.preventDefault();
    e.stopPropagation();
    // a cancelable 'cancel', as the browser sends a modal window, so a panel can refuse (e.g. while running)
    if (dlg.dispatchEvent(new Event('cancel', { cancelable: true }))) dlg.close();
  });
}

/** Keep --toolbar-h (on the root element) at the toolbar's height, which the windows are centered below. */
function trackToolbarHeight(bar) {
  if (!bar) return;
  const set = () => document.documentElement.style.setProperty('--toolbar-h', `${Math.round(bar.getBoundingClientRect().bottom)}px`);
  set();
  if (typeof ResizeObserver === 'function') new ResizeObserver(set).observe(bar);
  window.addEventListener('resize', set);
}

/** Make every window in the page movable (and the floating ones modeless). */
export function makeDialogsMovable(root = document) {
  trackToolbarHeight(root.querySelector?.('header.toolbar'));
  for (const dlg of root.querySelectorAll('dialog.header-dialog')) {
    makeMovable(dlg);
    if (dlg.hasAttribute('data-floating')) makeFloating(dlg);
  }
}
