// JPL Horizons (from Mira MX): reading its answers, and the shift of sunlight a body reflects.
import test from 'node:test';
import assert from 'node:assert/strict';

test('Horizons: reading the answer, and its explanations when there is no ephemeris', async () => {
  const { parseHorizons, ephemerisCsv, isoFromJd } = await import('../js/horizons.js');
  const result = [
    '*******************************************************************************',
    'JPL/HORIZONS                156 Xanthippe (A875 VD)        2026-Nov-15 14:50:00',
    '*******************************************************************************',
    'Target body name: 156 Xanthippe (A875 VD)         {source: JPL#123}',
    'Center body name: Earth (399)                     {source: DE441}',
    'Center-site name: Yerkes Observatory, Williams Bay',
    '*******************************************************************************',
    ' Date__(UT)__HR:MN:SC.fff, , , R.A._(ICRF), DEC__(ICRF), dRA*cosD,d(DEC)/dt,  APmag,   S-brt,             r,        rdot,            delta,      deldot,    S-O-T,/r,    S-T-O,',
    '******************************************************************************************************',
    '$$SOE',
    ' 2005-Sep-28 04:35:44.000, , , 350.10893426, 9.72110071, -28.12345, -13.45678, 12.34, 7.89, 2.618829491412, 1.2345678, 1.65312345678, -5.6789012, 162.4321,/T, 6.1234,',
    ' 2005-Sep-28 05:16:04.000,*, , 350.10583326, 9.71972183, -28.10001, -13.44002, 12.34, 7.89, 2.618831100000, 1.2345679, 1.65310000000, -5.6788000, 162.4330,/T, 6.1220,',
    '$$EOE',
    '*******************************************************************************',
  ].join('\n');
  const r = parseHorizons(JSON.stringify({ signature: { source: 'NASA/JPL Horizons API', version: '1.2' }, result }));
  assert.equal(r.target, '156 Xanthippe (A875 VD)');
  assert.equal(r.observer, 'Yerkes Observatory, Williams Bay');
  assert.equal(r.rows.length, 2);
  assert.deepEqual([r.rows[0].ra, r.rows[0].dec, r.rows[0].dRA, r.rows[0].dDec, r.rows[0].mag], [350.10893426, 9.72110071, -28.12345, -13.45678, 12.34]);
  assert.deepEqual([r.rows[1].r, r.rows[1].delta, r.rows[1].elong, r.rows[1].phase], [2.6188311, 1.6531, 162.433, 6.122]);
  // RA and Dec under one heading (sexagesimal style) are still two columns
  const combined = result.replace(' R.A._(ICRF), DEC__(ICRF),', ' R.A.___(ICRF)___DEC,');
  const r2 = parseHorizons(combined.replace(/ 9\.7211\d+,/, ' 9.7211,').replace(/, -28\.12345/, ', -28.12345'));
  assert.equal(r2.rows[0].dec, 9.7211);
  // No ephemeris: Horizons' own words come back with the error
  assert.throws(() => parseHorizons(JSON.stringify({ result: 'No matches found.\n' })), (e) => /found no object/.test(e.message) && /No matches found/.test(e.reply));
  const several = 'Small-body Index Search Results\n Comet AND asteroid index search:\n    NAME = HYAKUTAKE;\n Matching small-bodies:\n    Record #  Epoch-yr  >MATCH DESIG<  Primary Desig  Name\n    --------  --------  -------------  -------------  -------------------------\n    90001122    1996    C/1996 B2      C/1996 B2      Hyakutake\n    90001108    1995    C/1995 Y1      C/1995 Y1      Hyakutake\n';
  assert.throws(() => parseHorizons(JSON.stringify({ result: several })), (e) => /several objects/.test(e.message) && /C\/1996 B2/.test(e.reply));
  assert.throws(() => parseHorizons(JSON.stringify({ error: 'Cannot interpret date. Type "?!" for help.' })), /Horizons: Cannot interpret date/);
  // CSV with the image each position belongs to
  const csv = ephemerisCsv([{ name: 'xan1.fts', start: 2453641.6911343, exposure: 60, mid: 2453641.6914815, ...r.rows[0] }]);
  assert.match(csv.split('\n')[1], /^xan1\.fts,2005-09-28T04:35:14\.0,60\.0,2005-09-28T04:35:44\.0,2453641\.69148\d,350\.108934,9\.721101,-28\.123,-13\.457,12\.34,/);
  assert.equal(isoFromJd(2453641.6914815), '2005-09-28T04:35:44');
});

test('Horizons: the radial velocities, and the shift of reflected sunlight', async () => {
  const { parseHorizons, reflectedShift, horizonsCommand, observerParams, C_KMS } = await import('../js/horizons.js');
  const result = ['Target body name: 4 Vesta (A807 FA)', ' Date__(UT)__HR:MN:SC.fff, , , R.A._(ICRF), DEC__(ICRF), dRA*cosD,d(DEC)/dt,  APmag,   S-brt,             r,        rdot,            delta,      deldot,    S-O-T,/r,    S-T-O,', '$$SOE',
    ' 2026-Nov-07 22:03:30.000, , , 10.0, 5.0, 1, 2, 6.5, 5, 2.3, 3.5, 1.4, -12.25, 150,/T, 10,', '$$EOE'].join('\n');
  const row = parseHorizons(result).rows[0];
  assert.equal(row.rdot, 3.5);
  assert.equal(row.deldot, -12.25);
  const s = reflectedShift(row);
  assert.equal(s.v, -8.75);
  assert.ok(Math.abs(s.z - ((1 + 3.5 / C_KMS) * (1 - 12.25 / C_KMS) - 1)) < 1e-15);
  assert.equal(reflectedShift({ rdot: null, deldot: 1 }), null);
  assert.equal(horizonsCommand('4 Vesta'), '4;');
  assert.equal(horizonsCommand('Jupiter'), '599');
  assert.equal(horizonsCommand('C/1996 B2 (Hyakutake)'), 'DES=C/1996 B2;CAP;NOFRAG;');
  assert.deepEqual(observerParams({ code: '695' }), { CENTER: "'695@399'" });
});
