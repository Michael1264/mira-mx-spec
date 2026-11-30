/**
 * Undo and redo for header changes: edits in the Header window, degree
 * keywords and plate solving. Each HDU keeps its own history, as the
 * headers before each change (headers are replaced, never changed in place,
 * so the card lists can be kept as they are). No DOM dependencies.
 */

/** The most changes kept for each HDU. */
export const HISTORY_LIMIT = 100;

/**
 * Record a change about to be made to the HDU's header: what the header is
 * now, and a short description of the change (shown as "Undo <label>").
 * Any changes that were undone can no longer be redone.
 */
export function recordHeaderChange(hdu, label) {
  const h = (hdu.headerHistory ??= { undo: [], redo: [] });
  h.undo.push({ cards: hdu.header.cards, edited: !!hdu.edited, label });
  if (h.undo.length > HISTORY_LIMIT) h.undo.shift();
  h.redo.length = 0;
}

/**
 * Step back ('undo') or forward ('redo') one change. Returns the header to
 * restore, {cards, edited, label}, or null when there is nothing to step to.
 * The header the HDU has now is kept, so the step can be reversed.
 */
export function stepHeaderHistory(hdu, dir) {
  const h = hdu.headerHistory;
  const from = dir === 'undo' ? h?.undo : h?.redo;
  if (!from?.length) return null;
  const entry = from.pop();
  (dir === 'undo' ? h.redo : h.undo).push({ cards: hdu.header.cards, edited: !!hdu.edited, label: entry.label });
  return entry;
}

/** The change Undo and Redo would undo or redo (their labels), or null. */
export function headerHistoryLabels(hdu) {
  const h = hdu?.headerHistory;
  return { undo: h?.undo.at(-1)?.label ?? null, redo: h?.redo.at(-1)?.label ?? null };
}
