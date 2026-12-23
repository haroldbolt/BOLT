import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import path from 'node:path';

export async function splitPreview(origin,destination,items) {
  assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
  const {chromium,devices}=createRequire(import.meta.url)(process.env.BOLT_BROWSER_MODULE || 'playwright-core');
  const browser=await chromium.launch({executablePath:process.env.BOLT_TEST_CHROME || undefined});
  try {
    for(const profile of ['movil','escritorio']) {
      const context=await browser.newContext({...(profile==='movil' ? devices['Pixel 7'] : {}),
        viewport:profile==='movil'?{width:390,height:844}:{width:1440,height:900},
        locale:'es-CO',timezoneId:'America/Bogota',serviceWorkers:'block'});
      let submitted=0;
      await context.route('**/*',route=>{
        const req=route.request(), url=new URL(req.url());
        if (url.pathname==='/api/v1/orders' && req.method()==='POST') {submitted++;return route.abort();}
        return url.origin===origin ? route.continue() : route.abort();
      });
      const page=await context.newPage();
      page.setDefaultTimeout(10000);
      try {
        await page.goto(origin);
        await page.evaluate(({destination,items})=>{
          localStorage.setItem('bolt_pets_tour_completed','true');
          localStorage.setItem('bolt_pets_guest_addresses_v1',JSON.stringify({version:1,addresses:[],current:destination}));
          localStorage.setItem('bolt_pets_guest_cart_v1',JSON.stringify({version:1,items}));
        },{destination,items});
        await page.reload();
        await page.getByRole('button',{name:/Ver carrito/}).click();
        const notice=page.getByText('Por el peso de tu pedido, lo enviaremos con más de un conductor',{exact:true});
        await notice.waitFor();
        const capture=async name=>{
          if(process.env.BOLT_TEST_SCREENSHOTS) await page.screenshot({animations:'disabled',
            path:path.join(process.env.BOLT_TEST_SCREENSHOTS,'division-'+profile+'-'+name+'.png')});
        };
        await capture('carrito');
        await page.getByRole('button',{name:'Continuar con el pedido'}).click();
        await page.waitForURL('**/checkout');
        await notice.waitFor();
        assert.equal(await page.getByText(/repartidor asignado|conductor asignado/i).count(),0);
        await notice.scrollIntoViewIfNeeded();
        await capture('aviso');
        await page.getByText(/Cada repartidor cobrará/).waitFor();
        const shares=await page.getByRole('list',{name:'Efectivo por entrega'}).locator('strong').allInnerTexts();
        assert.equal(shares.length,3);
        assert.equal(shares.reduce((s,x)=>s+Number(x.replace(/[^0-9]/g,'')),0),69999);
        await page.getByText('Envío (Turbo Dividido):',{exact:true}).waitFor();
        const sum=page.getByText('Total final:',{exact:true}).locator('..');
        assert.equal(Number((await sum.innerText()).replace(/[^0-9]/g,'')),69999);
        await sum.scrollIntoViewIfNeeded();
        await capture('total');
        assert.equal(submitted,0);
        console.log('PASS',profile,'3 entregas, aviso, total COP 69.999 y cero envíos de formulario.');
      } catch (error) {
        console.log((await page.locator('body').innerText()).slice(-1050)); throw error;
      } finally {await context.close();}
    }
  } finally {await browser.close();}
}

export async function reviewPreview(origin,staff) {
  assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
  const {chromium,devices}=createRequire(import.meta.url)(process.env.BOLT_BROWSER_MODULE || 'playwright-core');
  const browser=await chromium.launch({executablePath:process.env.BOLT_TEST_CHROME || undefined});
  try {
    for(const profile of ['movil','escritorio']) {
      const context=await browser.newContext({...(profile==='movil' ? devices['Pixel 7'] : {}),
        viewport:profile==='movil'?{width:390,height:844}:{width:1440,height:900},
        locale:'es-CO',timezoneId:'America/Bogota',serviceWorkers:'block'});
      await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      const page=await context.newPage();
      page.setDefaultTimeout(12000);
      try {
        await page.goto(origin);
        await page.evaluate(()=>localStorage.setItem('bolt_pets_tour_completed','true'));
        await page.reload();
        await page.getByRole('searchbox',{name:'Buscar producto o marca'}).fill('Alimento de prueba');
        const item=page.getByRole('radio',{name:'1 unidad',exact:true}).first();
        await item.waitFor({state:'attached'});
        await page.getByText('1 unidad',{exact:true}).first().click();
        assert.ok(await item.isChecked());
        await page.getByText('Estamos verificando el peso y las medidas para la entrega.').first().waitFor();
        assert.equal(await page.getByRole('button',{name:/^Agregar Alimento de prueba, 1 unidad/}).first().isDisabled(),true);
        const capture=async name=>{
          if(process.env.BOLT_TEST_SCREENSHOTS) await page.screenshot({animations:'disabled',
            path:path.join(process.env.BOLT_TEST_SCREENSHOTS,'unidad-'+profile+'-'+name+'.png')});
        };
        await capture('catalogo');
        await page.goto(origin+'/admin/nuevo/?view=inventory&sede=HUB_ALAMOS');
        await page.locator('input[type=email]').fill(staff.email);
        await page.locator('input[type=password]').fill(staff.password);
        await page.getByRole('button',{name:'Ingresar',exact:true}).click();
        await page.getByRole('checkbox',{name:'Solo pendientes de revisión de entrega'}).check();
        const search=page.getByRole('searchbox',{name:/Buscar por SKU/});
        await search.fill('9005');
        const table=page.locator('.ba-inventory-list');
        await table.getByText('1 unidad de venta · peso sin registrar').waitFor();
        await table.getByText('ID de variante 9004').waitFor({state:'hidden'});
        await table.getByText('ID de variante 9005').scrollIntoViewIfNeeded();
        await capture('admin');
        assert.equal(await table.locator('tbody tr').count(),1);
        console.log('PASS presentación, revisión por ID en Admin y bloqueo de compra sin peso',profile);
      } catch(error) {
        console.error((await page.locator('body').innerText()).slice(-1150));throw error;
      } finally {await context.close();}
    }
  } finally {await browser.close();}
}
