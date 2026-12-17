/**
 * Test connections (Settings): the program on this computer (server.js, POST
 * /net-test) tries each online service Mira MX Spec uses, timing the name
 * lookup, a connection to its IPv4 and IPv6 addresses, and a small request
 * made the way the program makes its requests. This tells a problem on this
 * computer or its network (a name that can't be looked up, a blocked or broken
 * route) from a service that is down, slow, or closed for maintenance. From
 * Mira MX; the words for the results (netTestRows, netTestText) have no DOM
 * dependencies.
 */

import { VIZIER_SERVERS, vizierUrl, finderUrl } from './sky.js';
import { SESAME_URL, SESAME_MIRROR, MAST_RESOLVER_URL, NED_LOOKUP_URL, sdssSearchUrl, MAST_API, esoSearchUrl, nistUrl, CALSPEC } from './remote.js';

/** What the test asks: the name resolvers, and each archive, for a little about M42. */
export function netTestTargets() {
  return [
    { label: 'CDS Sesame (names, SIMBAD redshifts)', url: `${SESAME_URL}/S?M42` },
    { label: 'Sesame mirror at Harvard', url: `${SESAME_MIRROR}/S?M42` },
    { label: 'MAST name resolver (STScI)', url: `${MAST_RESOLVER_URL}?name=M42&outputFormat=JSON` },
    { label: 'NED (names, redshifts)', url: `${NED_LOOKUP_URL}?name=M42` },
    { label: 'SDSS SkyServer (spectra)', url: sdssSearchUrl(83.822, -5.391, 30, 1) },
    { label: 'MAST archive (Hubble, JWST, IUE)', url: `${MAST_API}?request=${encodeURIComponent(JSON.stringify({ service: 'Mast.Name.Lookup', params: { input: 'M42', format: 'json' } }))}` },
    { label: 'ESO archive (spectra)', url: esoSearchUrl(83.822, -5.391, 30, 1) },
    { label: 'VizieR at CDS (star facts)', url: vizierUrl(VIZIER_SERVERS[0].url, 'I/259/tyc2', 83.822, -5.391, 30, 1) },
    { label: 'VizieR mirror at IDIA (South Africa)', url: vizierUrl(VIZIER_SERVERS[1].url, 'I/259/tyc2', 83.822, -5.391, 30, 1) },
    { label: 'VizieR mirror at Harvard', url: vizierUrl(VIZIER_SERVERS[2].url, 'I/259/tyc2', 83.822, -5.391, 30, 1) },
    { label: 'CDS hips2fits (sky images)', url: finderUrl({ hips: 'CDS/P/DSS2/red', ra: 83.822, dec: -5.391, fovArcmin: 1, pixels: 16 }) },
    { label: 'NIST atomic lines', url: nistUrl('H I', 6500, 6600) },
    { label: 'STScI CALSPEC standards', url: `${CALSPEC}/` },
    { label: 'JPL Horizons (solar system)', url: 'https://ssd.jpl.nasa.gov/api/horizons.api?format=text&COMMAND=%27499%27&MAKE_EPHEM=%27NO%27&OBJ_DATA=%27YES%27' },
  ];
}

const sec = (ms) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

/** Why a step failed, in a few words, from the error code. */
export function netError(code) {
  const c = String(code ?? '');
  if (/ENOTFOUND/.test(c)) return 'name not found';
  if (/EAI_AGAIN/.test(c)) return 'name lookup failed for now';
  if (/ECONNREFUSED/.test(c)) return 'refused';
  if (/ECONNRESET/.test(c)) return 'connection reset';
  if (/ENETUNREACH|EHOSTUNREACH/.test(c)) return 'no route';
  if (/ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT/.test(c)) return 'timed out';
  if (/CERT|SSL|TLS/i.test(c)) return `secure connection failed (${c})`;
  return c;
}

/**
 * One row for each service tested: {label, lookup, ipv4, ipv6, answer, verdict, ok}. The verdict says in a few
 * words what is wrong, and where: this computer's network (lookup, connection) or the service (answer).
 */
export function netTestRows(report) {
  return (report?.results ?? []).map((r) => {
    const row = { label: r.label, host: r.host };
    row.lookup = r.lookup?.error ? `failed: ${netError(r.lookup.error)} (${sec(r.lookup.ms)})` : r.lookup ? `${sec(r.lookup.ms)} · ${r.lookup.addresses.length} address${r.lookup.addresses.length === 1 ? '' : 'es'}` : '';
    for (const fam of ['ipv4', 'ipv6']) {
      const c = r[fam];
      row[fam] = !c ? (r.lookup?.error ? '' : 'none') : c.error ? `failed: ${netError(c.error)}` : sec(c.ms);
    }
    const a = r.answer;
    row.answer = !a ? '' : a.error ? `failed: ${netError(a.error)}` : `HTTP ${a.status} · ${sec(a.ms)}${a.via ? ` · from ${a.via}` : ''}${a.data ? '' : a.title ? ` · web page “${a.title}”` : ` · ${a.type || 'no type'}`}`;
    let verdict, ok = false;
    if (r.lookup?.error) verdict = 'This computer could not look up the service’s name: a problem with the internet connection or its DNS (name) servers.';
    else if (r.ipv4?.error && (!r.ipv6 || r.ipv6.error)) verdict = 'The name was found, but no connection could be made: a firewall, a security program or the network may be blocking it, or the service is down.';
    else if (!a) verdict = '';
    else if (a.error) verdict = /no answer within/.test(a.error) ? 'Connected, but the service did not answer in time: it is slow, busy, or down.' : `Connected, but the request failed (${netError(a.error)}).`;
    else if (a.status >= 300 && a.status < 400) verdict = `The service sends its requests elsewhere (HTTP ${a.status}${a.location ? ` to ${a.location}` : ''}).`;
    else if (a.status >= 400) verdict = `The service answered with an error (HTTP ${a.status}): it may be down or closed for maintenance.`;
    else if (!a.data && a.title) verdict = `The service answered with a web page (“${a.title}”), not data: it may be closed for maintenance.`;
    else { verdict = a.via ? `Working, through ${a.via}: the service sends its requests there (answered in ${sec(a.ms)}).` : `Working (answered in ${sec(a.ms)}).`; ok = true; }
    if (ok && r.ipv6?.error && !r.ipv4?.error) verdict += ' Its IPv6 address could not be reached, but IPv4 works, which the program uses.';
    return { ...row, verdict, ok };
  });
}

/** The results as plain text, to copy and send (to Mirametrics support, say). */
export function netTestText(report) {
  const rows = netTestRows(report);
  const lines = [
    `Mira MX Spec connection test, ${report?.when ?? ''}`,
    `Program: Node ${report?.node ?? '?'} on ${report?.platform ?? '?'} · DNS servers: ${(report?.dnsServers ?? []).join(', ') || 'unknown'}${report?.proxyEnv ? ' · a proxy is set' : ''} · ${sec(report?.ms ?? 0)} in all`,
    '',
  ];
  for (const [i, r] of rows.entries()) {
    const raw = report.results[i];
    lines.push(`${r.label} (${r.host})`);
    lines.push(`  Name lookup: ${r.lookup}${raw.lookup?.addresses ? ` [${raw.lookup.addresses.slice(0, 4).join(', ')}]` : ''}`);
    if (r.ipv4 || r.ipv6) lines.push(`  Connect: IPv4 ${r.ipv4 || '—'} · IPv6 ${r.ipv6 || '—'}`);
    if (r.answer) lines.push(`  Request: ${r.answer}`);
    lines.push(`  → ${r.verdict}`);
  }
  return lines.join('\n');
}
