/**
 * Time keywords (Settings › Time keywords…, and the Missing time keywords
 * window): the keywords Mira MX Spec reads an image's time and exposure time from
 * (obs-time.js), and the window that opens when a tool needs a time, or an
 * exposure time, that some images' headers don't give in a keyword Mira MX Spec
 * knows. There the user picks the keyword that holds it (added to their list,
 * for that instrument or any image, and used from then on), or types a value;
 * either way the standard keywords can also be written into the headers.
 */

import {
  BUILTIN_TIME_KEYS, TIME_ROLES, readObsTime, timeCandidates, readTimeValue, isoOfJd, instrumentOf,
  userTimeKeys, addUserTimeKey, removeUserTimeKey, setTypedTime,
} from './obs-time.js';

const $ = (id) => document.getElementById(id);

/**
 * @param {Object} ctx
 * @param {() => Array<{id: any, name: string, header: any}>} ctx.frames  the open images (their shown HDU's header)
 * @param {() => any} ctx.currentId  the image shown
 * @param {(id: any, entries: Array<[string, any, string]>, history: string) => void} ctx.write  set keywords in an image's header (marked unsaved)
 * @param {() => void} ctx.save        keep the user's keywords (in the browser)
 * @param {() => void} ctx.changed     the times Mira MX Spec reads may have changed (refresh what shows them)
 * @param {() => boolean} ctx.writeChoice   the last choice of "Also write…" with a keyword
 * @param {(on: boolean) => void} ctx.setWriteChoice
 * @param {(msg: string, isError?: boolean) => void} ctx.setStatus
 */
export function initTimeKeysPanel(ctx) {
  const el = {
    dlg: $('tkDialog'), title: $('tkTitle'), sub: $('tkSub'), missing: $('tkMissing'), need: $('tkNeed'), images: $('tkImages'),
    keywordPane: $('tkKeywordPane'), typePane: $('tkTypePane'), candHint: $('tkCandHint'), cands: $('tkCands'),
    roleField: $('tkRoleField'), role: $('tkRole'), scopeInst: $('tkScopeInst'), scopeInstLabel: $('tkScopeInstLabel'),
    preview: $('tkPreview'), previewHead: $('tkPreviewHead'), typeHint: $('tkTypeHint'), typed: $('tkTyped'), sameAll: $('tkSameAll'),
    write: $('tkWrite'), writeText: $('tkWriteText'), list: $('tkList'), mine: $('tkMine'), builtin: $('tkBuiltin'),
    status: $('tkStatus'), pickShown: $('tkPickShown'), cancel: $('tkCancel'), use: $('tkUse'),
  };
  const modeInputs = [...document.querySelectorAll('input[name="tkMode"]')];
  const scopeInputs = [...document.querySelectorAll('input[name="tkScope"]')];
  /** The question open: {kind: 'time'|'exposure', frames, purpose, resolve, fromList} or null. */
  let ask = null;
  let chosen = null; // the keyword picked
  const say = (msg, kind = '') => { el.status.textContent = msg; el.status.className = `mosaic-status ${kind}`; };
  const isTime = () => ask?.kind !== 'exposure';
  const roleNow = () => (ask?.kind === 'exposure' ? 'exposure' : el.role.value);
  const mode = () => modeInputs.find((r) => r.checked)?.value ?? 'keyword';
  const lacks = (f, role) => (role === 'exposure' ? !(readObsTime(f.header).exposure > 0) : readObsTime(f.header).start == null);
  const fmtJd = (jd) => isoOfJd(jd).replace('T', ' ');

  // ------------------------------------------------------------ the question

  /**
   * Ask for the time (or exposure time) of the images that lack it, and wait
   * for the answer: 'used' (a keyword was added), 'typed', or 'cancel'.
   */
  function askFor(kind, frames, purpose, { fromList = false } = {}) {
    return new Promise((resolve) => {
      ask = { kind, frames, purpose, resolve, fromList };
      chosen = null;
      el.title.textContent = fromList ? 'Choose a time keyword' : 'Missing time keywords';
      el.sub.textContent = fromList ? frames[0]?.name ?? '' : `${frames.length} file${frames.length === 1 ? '' : 's'}`;
      el.list.hidden = true; el.missing.hidden = false;
      el.pickShown.hidden = true; el.cancel.hidden = false; el.use.hidden = false;
      el.cancel.textContent = fromList ? 'Back' : 'Cancel';
      // Exposure: the role is fixed; a time: start, middle or end (and, from the list, the exposure time too)
      el.role.replaceChildren(...Object.entries(TIME_ROLES).filter(([k]) => (fromList ? true : kind === 'exposure' ? k === 'exposure' : k !== 'exposure')).map(([k, v]) => new Option(v, k)));
      el.role.value = kind === 'exposure' ? 'exposure' : 'start';
      el.roleField.hidden = kind === 'exposure' && !fromList;
      say('');
      modeInputs.find((r) => r.value === 'keyword').checked = true;
      fill();
      if (!el.dlg.open) el.dlg.showModal();
    });
  }

  /** Fill the window for the question: what's missing, the candidates, the typed values. */
  function fill() {
    const role = roleNow();
    const time = role !== 'exposure';
    const n = ask.frames.length;
    const total = ctx.frames().length;
    el.need.textContent = ask.fromList
      ? `The header of ${ask.frames[0]?.name}: choose the keyword that holds the ${TIME_ROLES[role]}.`
      : `${time ? 'The time of the exposure' : 'The exposure time'}: ${n} of ${total} file${total === 1 ? ' has' : 's have'} none Mira MX Spec can read. ${ask.purpose}`;
    const shown = ask.frames.slice(0, 12);
    el.images.replaceChildren(...shown.map((f) => Object.assign(document.createElement('li'), { textContent: f.name })),
      ...(n > shown.length ? [Object.assign(document.createElement('li'), { textContent: `and ${n - shown.length} more` })] : []));
    el.images.hidden = ask.fromList;
    // The candidates across the images: each keyword once, those found in every image first
    const byKey = new Map();
    ask.frames.forEach((f) => {
      for (const c of timeCandidates(f.header, time ? 'start' : 'exposure')) {
        const e = byKey.get(c.keyword) ?? { ...c, count: 0 };
        e.count++;
        byKey.set(c.keyword, e);
      }
    });
    const cands = [...byKey.values()].map((c, i) => ({ c, i })).sort((a, b) => b.c.count - a.c.count || a.i - b.i).map((o) => o.c);
    if (chosen && !byKey.has(chosen)) chosen = null;
    if (!chosen && cands.length) chosen = cands[0].keyword;
    const none = !cands.length;
    modeInputs.find((r) => r.value === 'keyword').disabled = none;
    if (none && mode() === 'keyword') { modeInputs.find((r) => r.value === 'type').checked = true; }
    el.candHint.textContent = none
      ? (time ? 'No card in these headers holds a date or time. Type a value instead, or write DATE-OBS in the Header window (Copy to others… writes it in the other files too).' : 'No card in these headers looks like an exposure time. Type a value instead.')
      : `Keywords in ${n === 1 ? 'the header' : 'these headers'} whose values read as ${time ? 'a date and time (an ISO date with a time of day, a JD or an MJD)' : 'an exposure time in seconds'}. Click the one that holds it.`;
    const head = `<thead><tr><th></th><th>Keyword</th><th>Value${n > 1 ? ' (first file)' : ''}</th><th>Comment</th>${n > 1 ? '<th>In</th>' : ''}</tr></thead>`;
    el.cands.innerHTML = head;
    const tb = document.createElement('tbody');
    for (const c of cands) {
      const tr = document.createElement('tr');
      const radio = Object.assign(document.createElement('input'), { type: 'radio', name: 'tkCand', value: c.keyword, checked: c.keyword === chosen });
      radio.setAttribute('aria-label', c.keyword);
      const cells = [radio, c.keyword, String(c.value), c.comment, ...(n > 1 ? [`${c.count} of ${n}`] : [])];
      cells.forEach((v, i) => { const td = document.createElement('td'); if (v instanceof Node) td.append(v); else td.textContent = v; if (i === 2) td.className = 'tk-val'; tr.append(td); });
      tr.addEventListener('click', () => { chosen = c.keyword; radio.checked = true; preview(); });
      tb.append(tr);
    }
    el.cands.append(tb);
    // The instrument
    const inst = instrumentOf(ask.frames[0]?.header);
    const instKey = ask.frames[0]?.header?.get?.('INSTRUME') ? 'INSTRUME' : 'TELESCOP';
    el.scopeInst.textContent = inst ? `Files from this instrument (${instKey} = ${inst})` : 'Files from this instrument (the header names none)';
    scopeInputs[0].disabled = !inst;
    if (!inst) scopeInputs[1].checked = true; else if (!ask.scopeTouched) scopeInputs[0].checked = true;
    // The typed values
    el.typeHint.textContent = time
      ? 'The start of each exposure, in UT, as 2022-05-30T11:13:15. A row left empty stays without a time.'
      : 'The exposure time of each file, in seconds. A row left empty stays without one.';
    el.typed.innerHTML = `<thead><tr><th>File</th><th>${time ? 'Start (UT)' : 'Exposure time (s)'}</th></tr></thead>`;
    const tbody = document.createElement('tbody');
    for (const f of ask.frames) {
      const tr = document.createElement('tr');
      const td1 = Object.assign(document.createElement('td'), { textContent: f.name });
      const input = Object.assign(document.createElement('input'), { type: time ? 'text' : 'number', placeholder: time ? '2022-05-30T11:13:15' : 'seconds', spellcheck: false });
      if (!time) { input.min = '0'; input.step = 'any'; }
      input.dataset.id = String(f.id);
      input.setAttribute('aria-label', `${time ? 'Start' : 'Exposure time'} of ${f.name}`);
      const td2 = document.createElement('td'); td2.append(input);
      tr.append(td1, td2); tbody.append(tr);
    }
    el.typed.append(tbody);
    el.sameAll.hidden = ask.frames.length < 2;
    syncMode();
  }

  function syncMode() {
    const typed = mode() === 'type';
    el.keywordPane.hidden = typed; el.typePane.hidden = !typed;
    el.use.textContent = typed ? 'Use these values' : 'Use this keyword';
    const time = roleNow() !== 'exposure';
    el.writeText.textContent = time ? 'Also write DATE-OBS into these files’ headers (and DATE-END, MJD-OBS and EXPTIME when known)' : 'Also write EXPTIME into these files’ headers';
    // Typed values last only in the header; a keyword is read anyway, so writing is for other software
    el.write.checked = typed ? true : ctx.writeChoice();
    preview();
  }

  /** What Mira MX Spec would read with the keyword chosen, for each image. */
  function preview() {
    if (!ask || mode() !== 'keyword') return;
    const role = roleNow();
    const items = ask.frames.slice(0, 10).map((f) => {
      const li = document.createElement('li');
      const v = chosen ? f.header?.get?.(chosen) : undefined;
      const val = chosen ? readTimeValue(v, role === 'exposure' ? 'sec' : 'auto') : null;
      if (val === null) { li.textContent = `${f.name}: no ${chosen ?? 'keyword'} Mira MX Spec can read`; li.className = 'bad'; return li; }
      li.textContent = role === 'exposure' ? `${f.name}: exposure time ${+val.toFixed(4)} s` : `${f.name}: ${TIME_ROLES[role].replace(' of the exposure', '')} ${fmtJd(val)} UT`;
      return li;
    });
    if (ask.frames.length > 10) items.push(Object.assign(document.createElement('li'), { textContent: `and ${ask.frames.length - 10} more` }));
    el.preview.replaceChildren(...items);
    el.previewHead.hidden = !chosen;
  }

  /** The standard keywords for an image, from what Mira MX Spec reads now, that its header lacks. */
  function standardCards(header, source) {
    const r = readObsTime(header);
    const has = (k) => header?.get?.(k) !== undefined;
    const from = (k) => (source === 'typed' ? 'typed in Mira MX Spec' : `from ${String(r.from[k] ?? source).slice(0, 30)}`);
    const out = [];
    if (roleNow() !== 'exposure') {
      if (r.start != null && !has('DATE-OBS')) out.push(['DATE-OBS', isoOfJd(r.start), `[UTC] start of exposure, ${from('start')}`]);
      if (r.end != null && !has('DATE-END') && !/exposure/.test(r.from.end ?? '')) out.push(['DATE-END', isoOfJd(r.end), `[UTC] end of exposure, ${from('end')}`]);
      if (r.start != null && !has('MJD-OBS')) out.push(['MJD-OBS', +(r.start - 2400000.5).toFixed(8), `[d] start of exposure, ${from('start')}`]);
    }
    if (r.exposure > 0 && !has('EXPTIME') && !has('EXPOSURE') && !has('XPOSURE')) out.push(['EXPTIME', +r.exposure.toFixed(6), `[s] exposure time, ${from('exposure')}`]);
    return out;
  }

  function writeStandard(frames, source) {
    let n = 0;
    for (const f of frames) {
      const cards = standardCards(f.header, source);
      if (!cards.length) continue;
      ctx.write(f.id, cards, `Mira MX Spec: ${cards.map((c) => c[0]).join(', ')} written ${source === 'typed' ? 'as typed' : `from ${source}`}`);
      n++;
    }
    return n;
  }

  function useIt() {
    if (!ask) return;
    const role = roleNow();
    const write = el.write.checked;
    if (mode() === 'keyword') {
      if (!chosen) { say('Click the keyword that holds it, or choose Type a value.', 'error'); return; }
      const inst = instrumentOf(ask.frames[0]?.header);
      const any = scopeInputs[1].checked || !inst;
      addUserTimeKey({ keyword: chosen, role, instrument: any ? null : inst });
      ctx.save();
      ctx.setWriteChoice(write);
      const wrote = write ? writeStandard(ask.frames, chosen) : 0;
      ctx.changed();
      ctx.setStatus(`Mira MX Spec now reads the ${TIME_ROLES[role]} from ${chosen}${any ? '' : ` for ${inst}`}${wrote ? `, and wrote the standard keywords into ${wrote} header${wrote === 1 ? '' : 's'} (Save keeps them)` : ''}.`);
      finish('used');
      return;
    }
    // Typed values
    const inputs = [...el.typed.querySelectorAll('input')];
    const bad = [];
    const vals = inputs.map((inp) => {
      const t = inp.value.trim();
      if (!t) return null;
      const v = role === 'exposure' ? (Number(t) > 0 ? Number(t) : NaN) : readTimeValue(t.replace(' ', 'T'), 'iso');
      if (v === null || !Number.isFinite(v)) { bad.push(inp); return null; }
      return v;
    });
    if (bad.length) { say(`${bad.length} value${bad.length === 1 ? ' does' : 's do'} not read as ${role === 'exposure' ? 'seconds' : 'a date and time (2022-05-30T11:13:15)'}.`, 'error'); bad[0].focus(); return; }
    if (!vals.some((v) => v !== null)) { say('Type a value for at least one file, or Cancel.', 'error'); return; }
    let n = 0, wrote = 0;
    ask.frames.forEach((f, i) => {
      const v = vals[i];
      if (v === null) return;
      setTypedTime(f.header, role === 'exposure' ? { exposure: v } : { start: v });
      n++;
      if (write) {
        const cards = standardCards(f.header, 'typed');
        if (cards.length) { ctx.write(f.id, cards, `Mira MX Spec: ${cards.map((c) => c[0]).join(', ')} written as typed`); wrote++; }
      }
    });
    ctx.changed();
    ctx.setStatus(`Typed ${role === 'exposure' ? 'exposure times' : 'times'} for ${n} file${n === 1 ? '' : 's'}${wrote ? `, written into ${wrote === 1 ? 'its header' : 'their headers'} (Save keeps them)` : ' (kept until Mira MX Spec is closed or the header changes)'}.`);
    finish('typed');
  }

  function finish(answer) {
    const a = ask;
    ask = null;
    if (a?.fromList) { openList(); a.resolve(answer); return; }
    el.dlg.close();
    a?.resolve(answer);
  }

  // ------------------------------------------------------------ the list

  function openList() {
    ask = null;
    el.title.textContent = 'Time keywords';
    el.sub.textContent = '';
    el.missing.hidden = true; el.list.hidden = false;
    el.pickShown.hidden = false; el.cancel.hidden = true; el.use.hidden = true;
    say('');
    renderList();
    if (!el.dlg.open) el.dlg.showModal();
  }

  function renderList() {
    const mine = userTimeKeys();
    el.mine.innerHTML = '<thead><tr><th>Keyword</th><th>It is the</th><th>For</th><th>Added</th><th><span class="sr-only">Remove</span></th></tr></thead>';
    const tb = document.createElement('tbody');
    if (!mine.length) {
      const tr = document.createElement('tr');
      tr.append(Object.assign(document.createElement('td'), { colSpan: 5, textContent: 'None yet.' }));
      tb.append(tr);
    }
    mine.forEach((k, i) => {
      const tr = document.createElement('tr');
      for (const t of [k.keyword, TIME_ROLES[k.role], k.instrument ? `files from ${k.instrument}` : 'any file', k.added || '']) tr.append(Object.assign(document.createElement('td'), { textContent: t }));
      const b = Object.assign(document.createElement('button'), { type: 'button', className: 'btn small', textContent: 'Remove', title: `Stop reading the ${TIME_ROLES[k.role]} from ${k.keyword}` });
      b.addEventListener('click', () => { removeUserTimeKey(i); ctx.save(); ctx.changed(); renderList(); say(`${k.keyword} removed.`); });
      const td = document.createElement('td'); td.append(b); tr.append(td);
      tb.append(tr);
    });
    el.mine.append(tb);
    el.builtin.innerHTML = '<thead><tr><th>Quantity</th><th>Keywords, in the order tried</th></tr></thead>';
    const tb2 = document.createElement('tbody');
    for (const role of ['start', 'mid', 'end', 'exposure']) {
      const tr = document.createElement('tr');
      tr.append(Object.assign(document.createElement('td'), { textContent: TIME_ROLES[role] }));
      const td = document.createElement('td');
      td.textContent = BUILTIN_TIME_KEYS[role].map((e) => `${e.key}${e.withTime ? ' (+ TIME-OBS, UT or UTSTART)' : ''}${/ZTF/.test(e.note) ? ' (ZTF)' : ''}`).join(', ');
      tr.append(td); tb2.append(tr);
    }
    el.builtin.append(tb2);
  }

  // ------------------------------------------------------------ events

  for (const r of modeInputs) r.addEventListener('change', syncMode);
  for (const r of scopeInputs) r.addEventListener('change', () => { if (ask) ask.scopeTouched = true; });
  el.role.addEventListener('change', () => {
    if (!ask) return;
    // From the list, the exposure time is chosen from other candidates than a time
    const wasTime = ask.kind !== 'exposure';
    ask.kind = el.role.value === 'exposure' ? 'exposure' : 'time';
    if (wasTime !== (ask.kind !== 'exposure')) { const v = el.role.value; chosen = null; fill(); el.role.value = v; } else preview();
  });
  el.sameAll.addEventListener('click', () => {
    const inputs = [...el.typed.querySelectorAll('input')];
    const v = inputs.find((i) => i.value.trim())?.value ?? '';
    if (!v) { say('Type a value in the first row first.', 'error'); return; }
    for (const i of inputs) i.value = v;
  });
  el.use.addEventListener('click', useIt);
  el.cancel.addEventListener('click', () => (ask?.fromList ? finish('cancel') : el.dlg.close()));
  el.pickShown.addEventListener('click', () => {
    const f = ctx.frames().find((x) => x.id === ctx.currentId());
    if (!f) { say('Open a file first.', 'error'); return; }
    askFor('time', [f], '', { fromList: true });
  });
  el.dlg.addEventListener('close', () => { if (ask) { const a = ask; ask = null; a.resolve('cancel'); } });

  return {
    /**
     * Make sure these images have what a tool needs (`need`: 'start' and/or
     * 'exposure'), asking in the Missing time keywords window for those that
     * lack it. Resolves true when every one now has it.
     * @param {any[]} refs  frames or their ids
     * @param {{need: string[], purpose: string}} o
     */
    async ensure(refs, { need = ['start'], purpose = '' } = {}) {
      const all = ctx.frames();
      const frames = refs.map((r) => all.find((f) => f.id === r || f.id === r?.id)).filter(Boolean);
      for (const role of need) {
        const missing = frames.filter((f) => lacks(f, role));
        if (!missing.length) continue;
        const answer = await askFor(role === 'exposure' ? 'exposure' : 'time', missing, purpose);
        if (answer === 'cancel') {
          ctx.setStatus(`${missing.length} file${missing.length === 1 ? ' has' : 's have'} no ${role === 'exposure' ? 'exposure time' : 'time'} Mira MX Spec can read. Settings › Time keywords… chooses the keyword that holds it.`, true);
          return false;
        }
      }
      const now = ctx.frames();
      return frames.every((f) => need.every((role) => !lacks(now.find((g) => g.id === f.id) ?? f, role)));
    },
    openList,
    /** Whether the window is waiting for an answer. */
    busy: () => !!ask,
  };
}
