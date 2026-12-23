import assert from 'node:assert/strict';
import type { AddressSearchResult } from '../lib/addressSearch';
import type { DeliveryQuote } from '../lib/deliveryService';
import { createThreeStoreCashFixture, testSku } from './threeStoreCashFixture';

// The isolated pilot gets neither Google credentials nor external network access.
const app = await createThreeStoreCashFixture({ cadastre: true, cargoOnly: true });
try {
  await app.start(true);
  const municipality = 'Bogotá D.C.';
  const forward = (address: string) => app.request<AddressSearchResult>(
    '/geocode/forward?' + new URLSearchParams({ address, municipality }));
  const result = await forward('Carrera 86 # 43-55 Sur');
  assert.equal(result.status, 'SELECT_ADDRESS');
  assert.equal(result.candidates.length, 1);
  const [plate] = result.candidates;
  assert.equal(plate.source, 'BOGOTA_CADASTRE');
  assert.equal(plate.placeId, 'catastro-bogota:AAA0172TDWFPD01');
  assert.equal(plate.formattedAddress, 'Avenida Carrera 86 # 43-55 Sur, Bogotá D.C.');
  assert.equal(plate.locality, 'Kennedy');
  assert.deepEqual(plate.coordinates, { lat: 4.627981784, lng: -74.172594099 });

  // A nearby plate describes a pin. It must never move the pin back to the door.
  const pin = { lat: plate.coordinates.lat + 0.00002, lng: plate.coordinates.lng };
  const reverse = await app.request<{ status: string; source: string; approximate: boolean; address: string }>(
    '/geocode/reverse?lat=' + pin.lat + '&lng=' + pin.lng);
  assert.equal(reverse.status, 'OK');
  assert.equal(reverse.source, 'BOGOTA_CADASTRE');
  assert.equal(reverse.approximate, true);
  assert.equal(reverse.address, plate.formattedAddress);
  assert.ok(!('coordinates' in reverse));

  const quote = (coordinates: typeof pin) => app.request<DeliveryQuote>('/delivery/quote', { body: {
    items: [{ productId: testSku, quantity: 1 }], requestedMode: 'TURBO',
    destination: { address: reverse.address, municipality, coordinates },
  } });
  const entrance = await quote(plate.coordinates);
  const moved = await quote(pin);
  for (const [offer, point] of [[entrance, plate.coordinates], [moved, pin]] as const) {
    assert.equal(offer.assignedStoreId, 'HUB_KENNEDY', offer.message);
    assert.equal(offer.recommendedMode, 'TURBO', offer.message);
    assert.ok(offer.confirmationToken);
    assert.deepEqual(offer.destination.coordinates, point);
    assert.ok(offer.geographicDistanceMeters > 0);
  }
  assert.notEqual(entrance.confirmationToken, moved.confirmationToken);
  const other = await forward('Transversal 78K # 41A-04 Sur');
  assert.equal(other.status, 'SELECT_ADDRESS');
  assert.equal(other.candidates[0].placeId, 'catastro-bogota:AAA0043APAFPD01');
  assert.deepEqual(other.candidates[0].coordinates, { lat: 4.619522184, lng: -74.157444939 });
  assert.equal((await forward('Carrera 86 # 43-56 Sur')).status, 'NO_RESULTS');
  const missing = await app.request<{ status: string }>('/geocode/reverse?lat=4.6320297&lng=-74.1516306', { status: 404 });
  assert.equal(missing.status, 'ZERO_RESULTS');
  assert.deepEqual(app.cargoCalls(), []);
  const board = await app.request<{ orders: unknown[] }>('/admin/dispatch', { token: await app.login() });
  assert.deepEqual(board.orders, []);
  app.verifyNoEgress();
  console.log('PASS piloto sin Google: placa de Kennedy, pin aproximado y cotización Turbo en el punto elegido, sin crear pedidos.');
} finally {
  await app.dispose();
}
