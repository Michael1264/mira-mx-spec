/**
 * Loaded as a plain script before the program, so that a file dropped on the
 * page is never opened by the browser itself (which replaces the page with the
 * file's raw text), even if the program has not loaded. When the program is
 * not running, the status line says why the file was not opened.
 */
(function () {
  const hasFiles = (e) => !!e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
  const say = (text) => {
    const s = document.getElementById('status');
    if (s) { s.textContent = text; s.classList.add('error'); }
  };
  for (const type of ['dragenter', 'dragover', 'drop']) {
    window.addEventListener(type, (e) => { if (hasFiles(e)) e.preventDefault(); });
  }
  window.addEventListener('drop', (e) => {
    if (!window.miraReady && hasFiles(e)) {
      say(`${window.miraLoadError ? `The program could not start (${window.miraLoadError})` : 'The program has not finished loading'}, so the file was not opened. Reload the page (Ctrl+F5) and try again; open it from "Start Mira MX Spec" rather than by double-clicking index.html.`);
    }
  });
  window.addEventListener('error', (e) => { if (!window.miraReady) { window.miraLoadError = e.message || 'a script failed to load'; say(`The program could not start: ${window.miraLoadError}`); } });
})();
