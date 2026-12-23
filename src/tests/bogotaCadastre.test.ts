import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findBogotaCadastreAddress, reverseBogotaCadastreAddress } from '../lib/bogotaCadastre';

// Public primary-plate records, UAECD/IDECA, Datos Abiertos Bogotá (CC BY 4.0), 2026-11-24.
// https://datosabiertos.bogota.gov.co/dataset/placa-domiciliaria
const cade = {
  attributes: { PDOCODIGO: 'AAA0172TDWFPD01', PDONVIAL: 'AK 86', PDOTEXTO: '43 55 S', PDOTIPO: 1 },
  geometry: { x: -74.172594099, y: 4.627981784 },
};
const alcaldia = {
  attributes: { PDOCODIGO: 'AAA0043APAFPD01', PDONVIAL: 'TV 78K', PDOTEXTO: '41A 04 S', PDOTIPO: 1 },
  geometry: { x: -74.157444939, y: 4.619522184 },
};

const snapshot = (...features: unknown[]) => ({ spatialReference: { wkid: 4326 }, features });
const reply = (body: unknown, status = 200): typeof fetch => async () => Response.json(body, { status });
const street = 'Carrera 86 # 43-55 Sur';
const town = 'Bogotá D.C.';

test('lookup sends just a validated primary plate and offers its official coordinates for explicit selection', async () => {
  for (const [text, expected] of [
    [street, cade], ['Avenida-carrera 86 #43-55 Sur', cade],
    ['Transversal 78K No. 41 A - 04 Sur', alcaldia], ['Tv 78 K #41A Sur–4, Bogotá, Colombia', alcaldia],
  ] as const) {
    let calls = 0;
    const result = await findBogotaCadastreAddress(text, town, async (input, init) => {
      calls++;
      const url = new URL(String(input));
      assert.equal(url.origin + url.pathname, 'https://serviciosgis.catastrobogota.gov.co/arcgis/rest/services/catastro/placadomiciliaria/MapServer/0/query');
      assert.match(url.searchParams.get('where')!, /^PDOTIPO=1 AND PDONVIAL IN \('[A-Z0-9 ',]+'\) AND PDOTEXTO IN \('[A-Z0-9 ',]+'\)$/);
      assert.ok(url.searchParams.get('where')!.includes(expected.attributes.PDOTEXTO));
      assert.ok(url.searchParams.get('where')!.includes(expected.attributes.PDONVIAL));
      assert.equal(url.searchParams.get('outFields'), 'PDOCODIGO,PDONVIAL,PDOTEXTO,PDOTIPO');
      assert.equal(url.searchParams.get('resultRecordCount'), '2');
      assert.equal(url.searchParams.get('outSR'), '4326');
      assert.equal(init?.redirect, 'error');
      assert.equal(init?.credentials, 'omit');
      assert.ok(init?.signal);
      return Response.json(snapshot(expected));
    });
    assert.equal(calls, 1);
    assert.equal(result?.status, 'SELECT_ADDRESS');
    assert.equal(result.candidates.length, 1);
    const candidate = result.candidates[0];
    assert.equal(candidate.placeId, 'catastro-bogota:' + expected.attributes.PDOCODIGO);
    assert.equal(candidate.source, 'BOGOTA_CADASTRE');
    assert.match(result.message, /Catastro Bogotá/);
    assert.equal(candidate.locality, 'Kennedy');
    assert.deepEqual(candidate.coordinates, { lat: expected.geometry.y, lng: expected.geometry.x });
  }
});

test('unsupported inputs and municipalities never initiate a provider request', async () => {
  let calls = 0;
  const noRequest: typeof fetch = async () => { calls++; throw Error('unexpected remote request'); };
  for (const text of ['Carrera 86', 'Cra 86 #43', 'Carrera 86 #43-55 piso 4', street + ' apto 201', street + ' correo@test.invalid',
    street + ' / 4.628216,-74.173136', street + "' OR 1=1", street + ' URB', 'Tv 78K #41A Sur-04 Norte']) {
    assert.equal(await findBogotaCadastreAddress(text, town, noRequest), null);
  }
  for (const city of ['', 'Cota', 'Chía', 'Bogotá Norte', 'Soacha']) {
    assert.equal(await findBogotaCadastreAddress(street, city, noRequest), null);
  }
  assert.equal(calls, 0);
});

test('reuse requires one primary plate matching street, crossing, door number and cardinal inside Bogotá', async () => {
  const change = (attributes: Partial<typeof cade.attributes>) => ({ ...cade, attributes: { ...cade.attributes, ...attributes } });
  for (const body of [
    snapshot(), snapshot(cade, cade), { ...snapshot(cade), exceededTransferLimit: true }, { error: { code: 500 } },
    snapshot(change({ PDONVIAL: 'KR 85' })), snapshot(change({ PDOTEXTO: '43 55' })),
    snapshot(change({ PDOTEXTO: '43 55 E' })), snapshot(change({ PDOTEXTO: '43 56 S' })),
    snapshot(change({ PDOTEXTO: '43A 55 S' })), snapshot(change({ PDOTIPO: 2 })),
    snapshot(change({ PDOCODIGO: '' })), snapshot({ ...cade, geometry: { x: -74.101627, y: 4.809501 } }),
    { ...snapshot(cade), spatialReference: { wkid: 3857 } },
  ]) {
    assert.equal(await findBogotaCadastreAddress(street, town, reply(body)), null);
  }
  assert.equal(await findBogotaCadastreAddress('AK 86 #43-55', town, reply(snapshot(cade))), null);
  assert.equal(await findBogotaCadastreAddress(street, town, reply({}, 503)), null);
  assert.equal(await findBogotaCadastreAddress(street, town, async () => { throw Error('timeout'); }), null);
});

const point = { lat: cade.geometry.y, lng: cade.geometry.x };
const offset = (meters: number) => ({
  attributes: { ...cade.attributes, PDOCODIGO: 'FICTICIO', PDOTEXTO: '43 60 S' },
  geometry: { ...cade.geometry, y: point.lat + meters / 111_195 },
});

test('reverse lookup sends a bounded point query and returns only the nearest label for confirmation', async () => {
  const pin = Object.freeze({ lat: point.lat + 0.00002, lng: point.lng });
  const result = await reverseBogotaCadastreAddress(pin, async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin + url.pathname, 'https://serviciosgis.catastrobogota.gov.co/arcgis/rest/services/catastro/placadomiciliaria/MapServer/0/query');
    assert.equal(url.searchParams.get('geometry'), pin.lng + ',' + pin.lat);
    assert.equal(url.searchParams.get('geometryType'), 'esriGeometryPoint');
    assert.equal(url.searchParams.get('where'), 'PDOTIPO=1');
    assert.equal(url.searchParams.get('inSR'), '4326');
    assert.equal(url.searchParams.get('outSR'), '4326');
    assert.equal(url.searchParams.get('distance'), '25');
    assert.equal(url.searchParams.get('units'), 'esriSRUnit_Meter');
    assert.equal(init?.credentials, 'omit');
    assert.equal(init?.redirect, 'error');
    assert.ok(init?.signal);
    return Response.json(snapshot(offset(17), cade, offset(12)));
  });
  const address = 'Avenida Carrera 86 # 43-55 Sur, Bogotá D.C.';
  assert.deepEqual(result, { address, formattedAddress: address, status: 'OK', approximate: true,
    countryCode: 'CO', municipality: town, locality: 'Kennedy', source: 'BOGOTA_CADASTRE' });
});

test('BIS is retained in both directions and never falls back to the street without BIS', async () => {
  const bis = { ...cade, attributes: { ...cade.attributes, PDONVIAL: 'KR 78QBIS', PDOTEXTO: '6 05 ' } };
  const label = 'Carrera 78Q Bis # 6-05, Bogotá D.C.';
  assert.equal((await reverseBogotaCadastreAddress(point, reply(snapshot(bis))))?.address, label);
  for (const input of [label, 'Cra. 78Qbis #6-5', 'Kr 78 Q BIS No 6-05']) {
    const result = await findBogotaCadastreAddress(input, town, async url => {
      const where = new URL(String(url)).searchParams.get('where')!;
      assert.ok(where.includes("PDONVIAL IN ('KR 78QBIS')"));
      return Response.json(snapshot(bis));
    });
    assert.equal(result?.candidates[0].formattedAddress, label);
  }
  assert.equal(await findBogotaCadastreAddress('Cra 78Q # 6-05', town, reply(snapshot(bis))), null);
});

test('invalid and out-of-coverage pins never leave the server', async () => {
  let calls = 0;
  for (const pin of [{ lat: NaN, lng: point.lng }, { lat: 0, lng: 0 }, { lat: point.lng, lng: point.lat },
    { lat: 4.809501, lng: -74.101627 }, { lat: 4.192, lng: -74.174 }]) {
    assert.equal(await reverseBogotaCadastreAddress(pin, async () => { calls++; return Response.json(snapshot(cade)); }), null);
  }
  assert.equal(calls, 0);
});

test('a tie, bad primary plate, distant or incomplete result cannot silently relabel a pin', async () => {
  const invalid = (attrs: Partial<typeof cade.attributes>) => ({ ...cade, attributes: { ...cade.attributes, ...attrs } });
  for (const body of [
    snapshot(), snapshot(cade, offset(1)), snapshot(offset(26)), snapshot(null), snapshot(alcaldia),
    snapshot(invalid({ PDOTIPO: 2 })), snapshot(invalid({ PDOCODIGO: '' })),
    snapshot(invalid({ PDOTEXTO: '43' }), offset(12)), snapshot(invalid({ PDONVIAL: 'XX 86' })),
    snapshot(invalid({ PDOTEXTO: '43 55 S NOTAS' })), snapshot({ ...cade, geometry: { x: point.lng } }),
    { ...snapshot(cade), exceededTransferLimit: true }, { ...snapshot(cade), spatialReference: { wkid: 3857 } },
    { ...snapshot(cade), error: { code: 500 } },
  ]) assert.equal(await reverseBogotaCadastreAddress(point, reply(body)), null);
  assert.equal(await reverseBogotaCadastreAddress(point, reply({}, 503)), null);
  assert.equal(await reverseBogotaCadastreAddress(point, async () => { throw Error('timeout'); }), null);
});
