/**
 * Help: the User's Guide website, built into Mira MX Spec (guide/). The toolbar's
 * Help button opens its home page; a ? button on each sidebar section, the
 * Online data window and the header window opens the guide at the section that
 * explains it. The guide opens in its own browser tab, and each ? button
 * reuses that tab.
 *
 * guide/sections.json (written when the guide is built) says which page and
 * anchor each heading is on, so the links follow the guide when it changes.
 */

export const GUIDE_HOME = 'guide/index.html';
/** The name of the browser tab the guide opens in (so it is reused). */
export const GUIDE_TAB = 'mira-spec-guide';

/**
 * What each part of the window links to: an element id → the heading of a
 * section of the guide, or the title of a chapter ("12. Online data").
 */
export const HELP_TOPICS = {
  // Data tab
  dataPanel: 'Choosing a spectrum',
  cubePanel: 'IFU cubes',
  infoPanel: 'The SPECTRUM section',
  displayPanel: 'Display',
  framePanel: 'The FRAME DISPLAY section',
  inspectPanel: 'The FRAME INSPECTION section',
  overlayPanel: '7. Comparing spectra',
  printPanel: 'Printing and exporting the plot',
  sampPanel: 'Sending to other programs (SAMP)',
  cursorReadoutPanel: 'The cursor readout',
  // Tools tab
  linePanel: 'The LINE MEASUREMENT section',
  contPanel: '14. The continuum',
  centroidPanel: 'Centroid',
  smoothPanel: 'Smoothing',
  calPanel: '12. Wavelength calibration',
  extractPanel: 'The EXTRACTION section',
  // Analyze tab
  kwplotPanel: 'The keyword plot',
  statsPanel: 'Spectrum statistics',
  rvPanel: 'Radial velocities by cross-correlation',
  // Process tab
  reducePanel: 'Frame calibration',
  pmPanel: 'The pixel mask',
  combinePanel: 'Combining frames',
  crPanel: 'Removing cosmic rays',
  arithPanel: 'Frame arithmetic',
  fluxPanel: 'Flux calibration',
  tellPanel: 'Telluric correction',
  specCombinePanel: 'Combining spectra',
  batchPanel: '21. Batch processing',
  scriptPanel: '22. Scripting',
  plannerPanel: 'The Airmass planner',
  // The gear button's Settings
  settingsPanel: '23. Settings',
  // Windows
  calDialog: 'The Frame calibration window',
  onlineDialog: '16. Online data',
  headerDialog: 'The FITS header',
  mergeDialog: 'Merging HDUs into one file',
  netDialog: 'Testing connections',
  tableDialog: 'The Table window',
  saveAllDialog: 'Saving every spectrum at once',
  listMakerDialog: 'Mira file lists',
  batchDialog: 'The Batch window',
  scriptDialog: 'The Script window',
  plannerDialog: 'The Airmass planner',
  tkDialog: 'Missing time keywords',
  saveAsDialog: 'Saving an image on its own',
  binaryDialog: 'Opening arrays from Python and other programs',
};

/**
 * The guide address for a topic, from the guide's sections map
 * ({sections: {heading: 'page.html#id'}, chapters: {title: 'page.html'}}),
 * or the guide's home page when the topic is not in it.
 */
export function guideHref(topic, map) {
  const target = map?.sections?.[topic] ?? map?.chapters?.[topic];
  return target ? `guide/${target}` : GUIDE_HOME;
}

/** The ? link for a topic (its address is filled in once the sections map is read). */
function helpLink(topic, label) {
  const a = document.createElement('a');
  a.className = 'help-link';
  a.href = GUIDE_HOME;
  a.target = GUIDE_TAB;
  a.textContent = '?';
  a.dataset.topic = topic;
  a.title = `Help: ${label} in the User's Guide`;
  a.setAttribute('aria-label', `Help on ${label}`);
  return a;
}

/**
 * Add the ? links to the window and point the Help button and the links at
 * the guide. Returns a promise that settles once the addresses are set.
 */
export async function setUpHelp({ fetchFn = fetch } = {}) {
  const links = [];
  for (const [id, topic] of Object.entries(HELP_TOPICS)) {
    const el = document.getElementById(id);
    if (!el) continue;
    const label = (el.querySelector('h2')?.textContent || el.getAttribute('aria-label') || topic).trim();
    const a = helpLink(topic, label);
    if (el.matches('section.panel')) {
      // Sidebar section: top right, beside its title (not inside it: the title folds the section)
      const h2 = el.querySelector('h2');
      if (!h2) continue;
      el.classList.add('has-help');
      (h2.parentElement === el ? h2 : h2.parentElement).after(a);
    } else {
      // The Online data window and the header window: just before the close button
      const close = el.querySelector('#onlineClose, .dialog-head button[value="close"]');
      if (close) close.before(a); else continue;
    }
    links.push(a);
  }
  const helpBtn = document.getElementById('helpBtn');
  if (helpBtn) { helpBtn.href = GUIDE_HOME; helpBtn.target = GUIDE_TAB; }

  let map = null;
  try {
    const res = await fetchFn('guide/sections.json');
    if (res.ok) map = await res.json();
  } catch { /* the links stay on the guide's home page */ }
  for (const a of links) a.href = guideHref(a.dataset.topic, map);
  return map;
}
