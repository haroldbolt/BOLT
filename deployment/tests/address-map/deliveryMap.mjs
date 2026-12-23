import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// Checkout and order tracking share this map. All requests, including tiles, are intercepted.
export async function reviewDeliveryMap(browser) {
  const { outputFiles } = await build({
    stdin: { loader:'tsx', resolveDir:fileURLToPath(new URL('.', import.meta.url)), contents:`
      import {createRoot} from 'react-dom/client';
      import {LiveDeliveryMap} from '../../../src/components/customer/LiveDeliveryMap';
      const root = createRoot(document.querySelector('main'));
      window.draw = props => root.render(<LiveDeliveryMap {...props}/>);
    ` },
    bundle:true, write:false, jsx:'automatic',
    define:{ 'process.env.NODE_ENV':'"production"', 'import.meta.env':'{}' },
  });
  const css = await readFile(createRequire(import.meta.url).resolve('leaflet/dist/leaflet.css'), 'utf8');
  const page = await browser.newPage({viewport:{width:320,height:700}, hasTouch:true, isMobile:true});
  const unexpected = [], errors = [];
  let block = false, tiles = 0;
  try {
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const url = route.request().url();
      if (url === 'http://localhost/') return route.fulfill({contentType:'text/html', body:
        '<meta name="viewport" content="width=device-width, initial-scale=1"><main></main>'});
      if (/^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png$/.test(url)) {
        tiles++;
        if (block) return route.abort();
        return route.fulfill({contentType:'image/svg+xml',
          body:'<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="silver"/></svg>'});
      }
      unexpected.push(url);
      return route.abort();
    });
    await page.goto('http://localhost/');
    await page.addStyleTag({content:css + '.h-72{position:relative;height:288px}.size-full{width:100%;height:100%}.size-9{display:grid;width:36px;height:36px}'});
    await page.addScriptTag({content:outputFiles[0].text});
    const start = {lat:4.63, lng:-74.13}, end = {lat:4.64, lng:-74.12};
    const base = {origin:{name:'Sede ficticia',coordinates:start}, destination:{coordinates:end}, schematic:'fallback'};
    const draw = props => page.evaluate(value => window.draw(value), {...base,...props});
    const marker = kind => page.locator('.bolt-delivery-' + kind);
    const trail = page.locator('.leaflet-overlay-pane path');
    await draw({schematic:'always'});
    await page.getByText(/Esquema de ubicación/).waitFor();
    await draw({origin:null,destination:{}});
    await page.getByText(/Todavía no hay puntos/).waitFor();
    assert.equal(tiles, 0, 'Se pidieron mosaicos en simulación o sin coordenadas');
    await draw({});
    await page.locator('.leaflet-tile-loaded').first().waitFor();
    await page.getByRole('link',{name:'OpenStreetMap'}).waitFor();
    for (const kind of ['origin','destination']) {
      const {x,y,width,height} = await marker(kind).boundingBox();
      const map = await page.locator('.leaflet-container').boundingBox();
      assert.ok(x>map.x+42 && x+width<map.x+map.width-42 && y>map.y+18 && y+height<map.y+map.height-18,
        'El punto queda fuera del mapa o debajo de los controles');
    }
    assert.equal(await marker('courier').count(), 0);
    const courier = {coordinates:start,updatedAt:1700000000000,freshness:'live'};
    await draw({courier});
    await marker('courier').waitFor();
    const a = await marker('origin').locator('div').boundingBox(), b = await marker('courier').locator('div').boundingBox();
    assert.ok(Math.abs(a.x-b.x)>=36,'El repartidor tapa la sede en la recogida');
    assert.equal(await trail.count(), 0, 'Se inventó una ruta');
    const route = {source:'RECORDED_GPS', coordinates:[start, {lat:4.635,lng:-74.125}]};
    await draw({courier:{...courier,coordinates:route.coordinates[1]},route});
    await trail.waitFor();
    await draw({courier:{...courier,freshness:'stale'},route});
    await marker('courier').waitFor({state:'detached'});
    assert.equal(await trail.count(), 0, 'Se conservó la ruta con GPS vencido');
    await draw({schematic:'always'});
    await page.getByText(/Esquema de ubicación/).waitFor();
    block = true;
    // Request a different area so Chromium cannot reuse a decoded tile from the previous view.
    await draw({origin:null,destination:{coordinates:{lat:4.75,lng:-74.01}}});
    await page.getByText('Reintentar mapa de calles').waitFor();
    block = false;
    await page.getByText('Reintentar mapa de calles').click();
    await page.locator('.leaflet-tile-loaded').first().waitFor();
    await marker('destination').waitFor();
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
    console.log('PASS Checkout y seguimiento móvil con Leaflet, GPS autorizado, simulación y reintento de calles');
  } finally { await page.close(); }
}
