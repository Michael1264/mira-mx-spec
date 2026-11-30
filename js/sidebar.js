/**
 * The sidebar's tabs, folding sections and tool sections, laid out as in
 * Mira MX.
 *
 * - Four tabs (Data, Tools, Analyze, Process) each show their own sections;
 *   every section names its tab in data-tab. Settings (save, copy, restore,
 *   reset, startup, theme and the program's options) moved from a tab to the
 *   gear button at the right of the tabs in December 2026, as in Mira MX; it is
 *   wired in app.js.
 * - The Process tab (frame calibration, pixel mask, combining, cosmic rays,
 *   frame arithmetic, batch processing, scripting, the Airmass planner) has a "Show settings of all tools"
 *   box, as Mira MX's has: checking it unfolds every section of the tab,
 *   clearing it folds them to their titles (the default). It is checked while
 *   none of the tab's sections is folded.
 * - Click a section's title (or press Enter or Space on it) to fold or unfold
 *   it; folds are remembered.
 * - The Tools and Analyze tabs show only the tools that are on (on Analyze,
 *   LINE MEASUREMENT and CONTINUUM while Lines or Continuum is pressed).
 *   On Tools: SMOOTHING and WAVELENGTH
 *   CALIBRATION while their toolbar buttons are pressed, and EXTRACTION while
 *   a long-slit frame is open and Extract is pressed. "Show settings of tools that are off" shows
 *   them all.
 * - A section the program hides (one that needs a spectrum or a 2-D frame)
 *   stays hidden on its tab; a tab with nothing to show says why.
 */

import { SIDEBAR_TABS, SIDEBAR_SECTIONS, PROCESS_SECTIONS } from './settings.js';

/** Tabs whose sections a "Show settings of all tools" box folds and unfolds together. */
export const FOLD_TABS = { process: PROCESS_SECTIONS };

/** Sections of tools that are turned on and off → the toolbar button that does it. */
export const TOOL_SECTIONS = { smoothPanel: 'smoothBtn', calPanel: 'calBtn', extractPanel: 'extractBtn', centroidPanel: 'centroidBtn', linePanel: 'linesBtn', contPanel: 'regionsBtn' };
/** The "Show settings of tools that are off" box of each tab that has one. */
const SHOW_ALL = { tools: 'showAllTools', analyze: 'showAllAnalyze' };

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
    this.showAll = { tools: false, analyze: false };
    this.sections = [...el.querySelectorAll(':scope > section.panel[data-tab]')];
    this.tabButtons = [...el.querySelectorAll('.sidebar-tabs [data-tab]')];
    this.empties = [...el.querySelectorAll(':scope > .tab-empty[data-tab]')];
    this.toolsHeads = [...el.querySelectorAll(':scope > .tools-head[data-tab]')];
    this.showAllBoxes = Object.fromEntries(Object.entries(SHOW_ALL).map(([tab, id]) => [tab, el.querySelector('#' + id)]));
    this.toolEmpties = [...el.querySelectorAll('.tools-head .tools-empty[data-tab]')];
    this.foldBoxes = { process: el.querySelector('#showProcessSettings') };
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

    for (const [tab, box] of Object.entries(this.showAllBoxes)) {
      box?.addEventListener('change', () => {
        this.showAll[tab] = box.checked;
        this.update();
        this.onChange();
      });
    }

    // Sections appear and disappear as spectra and frames are opened, and as
    // the tools are turned on and off
    const watch = new MutationObserver(() => this.update());
    for (const s of this.sections) watch.observe(s, { attributes: true, attributeFilter: ['hidden'] });
    for (const id of Object.values(TOOL_SECTIONS)) {
      const b = document.getElementById(id);
      if (b) watch.observe(b, { attributes: true, attributeFilter: ['aria-pressed'] });
    }
    this.update();
  }

  /** Is the tool of a section on? */
  toolOn(id) {
    return document.getElementById(TOOL_SECTIONS[id])?.getAttribute('aria-pressed') === 'true';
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

  /** Open a section: its tab shown, unfolded, and scrolled to. */
  reveal(id) {
    const s = document.getElementById(id);
    if (!s) return;
    this.folded.delete(id);
    this.setTab(s.dataset.tab, { user: true });
    this.onChange();
    s.scrollIntoView({ block: 'start' });
  }

  /** Apply saved settings. */
  apply({ sidebarTab, sidebarFolded, showAllTools, showAllAnalyze }) {
    this.folded = new Set((sidebarFolded ?? []).filter((id) => SIDEBAR_SECTIONS.includes(id)));
    this.showAll = { tools: !!showAllTools, analyze: !!showAllAnalyze };
    for (const [tab, box] of Object.entries(this.showAllBoxes)) if (box) box.checked = this.showAll[tab];
    this.setTab(sidebarTab);
  }

  /** The state to save. */
  get settings() {
    return {
      sidebarTab: this.tab,
      sidebarFolded: SIDEBAR_SECTIONS.filter((id) => this.folded.has(id)),
      showAllTools: this.showAll.tools,
      showAllAnalyze: this.showAll.analyze,
    };
  }

  update() {
    for (const b of this.tabButtons) {
      const on = b.dataset.tab === this.tab;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    let shown = 0, toolsShown = 0, available = 0;
    for (const s of this.sections) {
      let show = s.dataset.tab === this.tab;
      if (show && !s.hidden) available++;
      if (show && TOOL_SECTIONS[s.id] && !this.showAll[s.dataset.tab] && !this.toolOn(s.id)) show = false;
      if (show && !s.hidden) {
        shown++;
        if (s.dataset.tab in SHOW_ALL && TOOL_SECTIONS[s.id]) toolsShown++;
      }
      s.classList.toggle('tab-hidden', !show);
      const folded = this.folded.has(s.id);
      s.classList.toggle('folded', folded);
      s.querySelector('h2.fold-title')?.setAttribute('aria-expanded', String(!folded));
    }
    for (const h of this.toolsHeads) h.classList.toggle('tab-hidden', h.dataset.tab !== this.tab);
    // "No tools are on", unless the tab already says there is nothing to show yet
    const tabEmpty = this.empties.some((p) => p.dataset.tab === this.tab) && available === 0;
    for (const p of this.toolEmpties) p.hidden = p.dataset.tab !== this.tab || toolsShown > 0 || tabEmpty;
    for (const p of this.empties) p.hidden = p.dataset.tab !== this.tab || available > 0;
    for (const [tab, box] of Object.entries(this.foldBoxes)) if (box) box.checked = (FOLD_TABS[tab] || []).every((id) => !this.folded.has(id));
  }
}
