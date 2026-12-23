import assert from 'node:assert/strict';
import test from 'node:test';
import {loadGoogleMapsConfig} from '../components/customer/GoogleMapsConfig';

const built = {apiKey:'browser-build-test', addressMapId:'old-address', trackingMapId:'old-tracking'};

test('dirección y seguimiento usan los identificadores de la configuración pública del mismo proyecto', async () => {
  const settings = await loadGoogleMapsConfig(async (path, init) => {
    assert.equal(path, '/api/v1/maps/config');
    assert.equal(init?.cache, 'no-store');
    assert.ok(init?.signal);
    return Response.json({googleMaps:{apiKey:' browser-runtime-test ', addressMapId:' address ', trackingMapId:'tracking', extra:'ignore'}});
  }, built);
  assert.deepEqual(settings, {apiKey:'browser-runtime-test',addressMapId:'address',trackingMapId:'tracking'});
  const withoutIds = await loadGoogleMapsConfig(async () => Response.json({googleMaps:{apiKey:'runtime'}}), built);
  assert.deepEqual(withoutIds, {apiKey:'runtime',addressMapId:undefined,trackingMapId:undefined});
});

test('la configuración ausente o fallida conserva la compilación anterior o permite OpenStreetMap', async () => {
  for (const read of [
    async () => Response.json({}),
    async () => Response.json({googleMaps:{apiKey:' ',addressMapId:'ignored'}}),
    async () => Response.json({googleMaps:{apiKey:42}}),
    async () => Response.json({googleMaps:{apiKey:'should-not-load'}}, {status:503}),
    async () => new Response('<html>Versión antigua</html>'),
    async () => {throw Error('sin conexión');},
  ]) {
    assert.equal(await loadGoogleMapsConfig(read, built), built);
    assert.equal(await loadGoogleMapsConfig(read, null), null);
  }
});
