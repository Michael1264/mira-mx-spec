/**
 * The sidebar's tabs, folding sections and tool sections, laid out as in
 * Mira MX.
 *
 * - Four tabs (Data, Tools, Analyze, Process) each show their own sections;
 *   every section names its tab in data-tab. Settings (save, copy, restore,
 *   reset, startup, theme and the program's options) moved from a tab to the
 *   gear button at the right of the tabs in December 2026, as in Mira MX; it is
 *   wired in app.js.
 * - The Tools tab (line measurement, the continuum, the centroid, smoothing,
 *   wavelength calibration, extraction: the tools of the toolbar), the Analyze
 *   tab (the keyword plot, statistics, radial velocity) and the Process tab
 *   (frame calibration, the pixel mask, combining, cosmic rays, frame
 *   arithmetic, batch processing, scripting, the Airmass planner) each have a
 *   "Show settings for all tools" box, as Mira MX's Process tab has: checking it
 *   unfolds every section of the tab, clearing it folds them to their titles
 *   (the default). It is checked while none of the tab's sections is folded.
 * - Click a section's title (or press Enter or Space on it) to fold or unfold
 *   it; folds are remembered.
 * - Turning a tool on with its toolbar button (or its key) opens the Tools tab
 *   at its section, unfolded; turning it off folds the section to its title.
 *   The tool's own Enable box in its section changes neither.
 * - A section the program hides (one that needs a spectrum or a 2-D frame)
 *   stays hidden on its tab; a tab with nothing to show says why.
 */

import { SIDEBAR_TABS, SIDEBAR_SECTIONS, PROCESS_SECTIONS, TOOL_TAB_SECTIONS, ANALYZE_SECTIONS } from './settings.js';

/** Tabs whose sections a "Show settings for all tools" box folds and unfolds together. */
export const FOLD_TABS = { tools: TOOL_TAB_SECTIONS, analyze: ANALYZE_SECTIONS, process: PROCESS_SECTIONS };

/** Sections of tools that are turned on and off → the toolbar button that does it. */
export const TOOL_SECTIONS = { smoothPanel: 'smoothBtn', calPanel: 'calBtn', extractPanel: 'extractBtn', centroidPanel: 'centroidBtn', linePanel: 'linesBtn', contPanel: 'regionsBtn', inspectPanel: 'inspectBtn' };

export class Sidebar {
  /**
   * @param {HTMLElement} el  the sidebar
   * @param {{onChange?: () => void}} options  called when the tab, the folds, or "show all" change (to save settings)
   */
  constructor(el, { onChange = () => {} } = {}) {
    this.el = el;
    this.onChange = onChange;
    this.tab = 'data';
    this.folded = new Set();
    this.sections = [...el.querySelectorAll(':scope > section.panel[data-tab]')];
    this.tabButtons = [...el.querySelectorAll('.sidebar-tabs [data-tab]')];
    this.empties = [...el.querySelectorAll(':scope > .tab-empty[data-tab]')];
    this.toolsHeads = [...el.querySelectorAll(':scope > .tools-head[data-tab]')];
    this.foldBoxes = { tools: el.querySelector('#showToolsSettings'), analyze: el.querySelector('#showAnalyzeSettings'), process: el.querySelector('#showProcessSettings') };
    for (const [tab, box] of Object.entries(this.foldBoxes)) box?.addEventListener('change', () => this.showTabSettings(tab, box.checked));

    for (const b of this.tabButtons) {
      b.addEventListener('click', () => this.setTab(b.dataset.tab, { user: true }));
      b.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        const i = this.tabButtons.indexOf(b) + (e.key === 'ArrowRight' ? 1 : -1);
        const next = this.tabButtons[(i + this.tabButtons.length) % this.tabButtons.length];
        this.setTab(next.dataset.tab, { user: true });
        next.focus();
      });
    }

    for (const s of this.sections) {
      const h = s.querySelector('h2');
      if (!h) continue;
      h.classList.add('fold-title');
      h.tabIndex = 0;
      h.setAttribute('role', 'button');
      h.title = 'Click to fold or unfold this section';
      const toggle = () => this.toggleFold(s.id);
      h.addEventListener('click', toggle);
      h.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
    }

    // A tool turned on or off by the person (a click or a key outside the sidebar), not by the program as it starts
    // or opens a file: its section opens or folds. The mark lasts until the event's own work is done.
    this.byHand = null;
    const mark = (e) => {
      this.byHand = { inSidebar: !!e.target?.closest?.('.sidebar') };
      setTimeout(() => { this.byHand = null; });
    };
    for (const type of ['click', 'keydown', 'change']) document.addEventListener(type, mark, true);

    // Sections appear and disappear as spectra and frames are opened
    const watch = new MutationObserver((records) => {
      for (const r of records) {
        if (r.attributeName !== 'aria-pressed') continue;
        const on = r.target.getAttribute('aria-pressed') === 'true';
        if (on === (r.oldValue === 'true') || !this.byHand || this.byHand.inSidebar) continue;
        const id = Object.keys(TOOL_SECTIONS).find((k) => TOOL_SECTIONS[k] === r.target.id);
        if (!id) continue;
        if (on) this.reveal(id);
        else if (!this.folded.has(id)) { this.folded.add(id); this.onChange(); }
      }
      this.update();
    });
    for (const s of this.sections) watch.observe(s, { attributes: true, attributeFilter: ['hidden'] });
    for (const id of Object.values(TOOL_SECTIONS)) {
      const b = document.getElementById(id);
      if (b) watch.observe(b, { attributes: true, attributeFilter: ['aria-pressed'], attributeOldValue: true });
    }
    this.update();
  }

  setTab(tab, { user = false } = {}) {
    if (tab === 'settings') tab = 'data'; // Settings moved to the gear button
    if (!(tab in SIDEBAR_TABS)) tab = 'data';
    const changed = tab !== this.tab;
    this.tab = tab;
    this.update();
    if (changed) this.el.scrollTop = 0;
    if (user && changed) this.onChange();
  }

  toggleFold(id) {
    if (this.folded.has(id)) this.folded.delete(id); else this.folded.add(id);
    this.update();
    this.onChange();
  }

  /** Unfold all of a tab's sections (true) or fold them to their titles (false). */
  showTabSettings(tab, show) {
    for (const id of FOLD_TABS[tab] || []) { if (show) this.folded.delete(id); else this.folded.add(id); }
    this.update();
    this.onChange();
  }

  /** Open a section: its tab shown, unfolded, and scrolled to (unfolded only, while the program hides it). */
  reveal(id) {
    const s = document.getElementById(id);
    if (!s) return;
    this.folded.delete(id);
    if (s.hidden) { this.update(); this.onChange(); return; }
    this.setTab(s.dataset.tab, { user: true });
    this.onChange();
    s.scrollIntoView({ block: 'start' });
  }

  /** Apply saved settings. */
  apply({ sidebarTab, sidebarFolded }) {
    this.folded = new Set((sidebarFolded ?? []).filter((id) => SIDEBAR_SECTIONS.includes(id)));
    this.setTab(sidebarTab);
  }

  /** The state to save. */
  get settings() {
    return {
      sidebarTab: this.tab,
      sidebarFolded: SIDEBAR_SECTIONS.filter((id) => this.folded.has(id)),
    };
  }

  update() {
    for (const b of this.tabButtons) {
      const on = b.dataset.tab === this.tab;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    let available = 0;
    for (const s of this.sections) {
      const show = s.dataset.tab === this.tab;
      if (show && !s.hidden) available++;
      s.classList.toggle('tab-hidden', !show);
      const folded = this.folded.has(s.id);
      s.classList.toggle('folded', folded);
      s.querySelector('h2.fold-title')?.setAttribute('aria-expanded', String(!folded));
    }
    for (const h of this.toolsHeads) h.classList.toggle('tab-hidden', h.dataset.tab !== this.tab);
    for (const p of this.empties) p.hidden = p.dataset.tab !== this.tab || available > 0;
    // Checked while every section of the tab that can be seen is unfolded
    for (const [tab, box] of Object.entries(this.foldBoxes)) {
      if (!box) continue;
      const ids = FOLD_TABS[tab] || [];
      const seen = ids.filter((id) => !document.getElementById(id)?.hidden);
      box.checked = (seen.length ? seen : ids).every((id) => !this.folded.has(id));
    }
  }
}
