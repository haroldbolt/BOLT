import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// Real Leaflet and modal, no Google key. All tiles and API responses stay in the browser test.
export async function reviewOpenStreetMap(browser) {
  const { outputFiles } = await build({
    stdin: { loader: 'tsx', resolveDir: fileURLToPath(new URL('.', import.meta.url)), contents: `
      import {createRoot} from 'react-dom/client';
      import {AddressConfirmationModal} from '../../../src/components/customer/AddressConfirmationModal';
      createRoot(document.querySelector('main')).render(<AddressConfirmationModal isOpen stores={[]}
        currentAddress="" currentDetails="" onClose={()=>{}} onConfirmAddress={()=>true} />);
    ` },
    bundle: true, write: false, jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
  });
  const css = await readFile(createRequire(import.meta.url).resolve('leaflet/dist/leaflet.css'), 'utf8');
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const points = [], unexpected = [];
  try {
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.href === 'http://localhost/') return route.fulfill({contentType:'text/html', body:
        '<meta name="viewport" content="width=device-width, initial-scale=1"><main></main>'});
      if (url.hostname === 'tile.openstreetmap.org') return route.fulfill({contentType:'image/svg+xml',
        body:'<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="silver"/></svg>'});
      if (url.origin === 'http://localhost' && url.pathname === '/api/v1/geocode/reverse') {
        points.push(Number(url.searchParams.get('lng')));
        return route.fulfill({json:{address:'Calle de prueba # 1-' + points.length, source:'BOGOTA_CADASTRE', approximate:true}});
      }
      unexpected.push(url.pathname);
      return route.abort();
    });
    await page.goto('http://localhost/');
    await page.addStyleTag({content: css + '\n[aria-label="Mapa de entrega"]{height:224px;width:100%}'});
    await page.addScriptTag({content:outputFiles[0].text});
    const map = page.getByRole('region', { name:'Mapa de entrega' });
    const pin = map.locator('.bolt-address-pin');
    await map.locator('.leaflet-tile-loaded').first().waitFor();
    assert.equal(await pin.count(), 0, 'El centro inicial no es el destino');
    await map.tap({position:{x:160,y:110}});
    await page.getByText('Revisa la placa aproximada', {exact:false}).waitFor();
    await map.locator('.leaflet-tile-loaded[src*="/17/"]').first().waitFor();
    const { x, y, width, height } = await pin.boundingBox();
    await page.mouse.move(x + width/2, y + height/2);
    await page.mouse.down();
    await page.mouse.move(x + width/2 + 50, y + height/2, {steps:8});
    await page.mouse.up();
    await page.getByText(/Revisa la placa aproximada.*1-2/).waitFor();
    assert.equal(points.length, 2);
    assert.ok(points[1] > points[0], 'El arrastre hacia el este no actualizó el destino');
    assert.deepEqual(unexpected, []);
    console.log('PASS Sin clave de Google se puede tocar el mapa y arrastrar el pin sin confirmar otra dirección');
  } finally { await page.close(); }
}
