import { createHash, timingSafeEqual } from 'node:crypto';
import type { Express, Request } from 'express';
import { urlencoded } from 'express';
import { validateTransportAttributes } from './transportPlanner';
import type { Order, Product } from '../types';
import type { DispatchProvider, ProviderShipmentContext } from './dispatchProviders';
import { TURBO_PICKUP_MINUTES } from './customerTrackingTiming';
import { KENNEDY_TRIAL_PRICE_COP } from './checkoutReadiness';
import { formatCOP } from './formatters';
import { isKennedyTrialTransfer } from './cargoPayment';

export const kennedyStoreId = 'HUB_KENNEDY';
export const kennedyCabanosSku = 'KEN-CABANOS-4U';
const path = '/prueba-kennedy';
const cookie = '__Host-bolt-kennedy';
const hash = (code: string) => createHash('sha256').update(code).digest('hex');

export function kennedyCheckoutConfig(env: NodeJS.ProcessEnv) {
  if (env.BOLT_ENGATIVA_TRIAL) {
    const { inviteHash, expiresAt, variantId, pickingPointId } = JSON.parse(env.BOLT_ENGATIVA_TRIAL);
    const cargoSettings = JSON.parse(env.BOLT_RAPPI_CARGO_SETTINGS || '{}');
    const site = cargoSettings.sites?.HUB_ALAMOS;
    if (env.BOLT_KENNEDY_CHECKOUT || !env.BOLT_SHOPIFY_CATALOG_FILE || env.BOLT_PILOT_CARGO_ONLY !== '1' ||
        typeof inviteHash !== 'string' || !/^[a-f0-9]{64}$/.test(inviteHash) ||
        typeof expiresAt !== 'string' || !Number.isFinite(Date.parse(expiresAt)) ||
        typeof variantId !== 'string' || !/^gid:\/\/shopify\/ProductVariant\/[1-9]\d*$/.test(variantId) ||
        !Number.isSafeInteger(pickingPointId) || pickingPointId <= 0 || pickingPointId === 16959 ||
        site?.pickingPointId !== pickingPointId || site.vehicleType !== 'BIKE' || !(site.maxLoadGrams > 0 && site.maxLoadGrams <= 50000))
      throw Error('Revisa la invitación, presentación y punto de recogida de Álamos.');
    return { inviteHash, expiresAt:Date.parse(expiresAt), variantId, cargoSettings, sku:'ENGATIVA',
      parcel:undefined, priceCOP:undefined, ownerTrial:false, shippingOnlyTrial:true, assumedTransfer:true as const,
      autoRequestTurbo:true, storeId:'HUB_ALAMOS' as const };
  }
  const raw = env.BOLT_KENNEDY_CHECKOUT;
  if (!raw) return;
  const { inviteHash, expiresAt, sku, parcel, cargoSettings, priceCOP, autoRequestTurbo, ownerTrial, shippingOnlyTrial, assumedTransfer } = JSON.parse(raw);
  if (assumedTransfer !== undefined && (typeof assumedTransfer !== 'boolean' ||
      (assumedTransfer && (shippingOnlyTrial !== true || autoRequestTurbo !== true || ownerTrial === true))))
    throw Error('La transferencia de prueba requiere una invitación privada de Kennedy con envío gratis y despacho automático.');
  if (shippingOnlyTrial === true && (ownerTrial === true || typeof autoRequestTurbo !== 'boolean' ||
      sku !== 'SHOPIFY-PILOT' || env.BOLT_PILOT_CARGO_ONLY !== '1' || !env.BOLT_SHOPIFY_PILOT))
    throw Error('La prueba con envío gratis requiere el catálogo verificado, Cargo y revisión del paquete sin cancelación automática.');
  if (env.BOLT_PILOT_CHECKOUT_ENABLED === '1' && ownerTrial !== true && shippingOnlyTrial !== true)
    throw Error('La prueba de Kennedy requiere el checkout público cerrado.');
  if (ownerTrial === true && (autoRequestTurbo !== true || env.BOLT_PILOT_CARGO_ONLY !== '1'))
    throw Error('La prueba con cancelación requiere Rappi Cargo y reserva automática.');
  if (typeof inviteHash !== 'string' || !/^[a-f0-9]{64}$/.test(inviteHash) ||
      typeof sku !== 'string' || !sku.trim() || typeof expiresAt !== 'string' || !Number.isFinite(Date.parse(expiresAt)) ||
      !validateTransportAttributes(parcel) || parcel.weightGrams + parcel.packagingGrams > 50_000 ||
      (sku === kennedyCabanosSku && (!Number.isSafeInteger(priceCOP) || priceCOP <= 0)) ||
      cargoSettings?.sites?.[kennedyStoreId]?.pickingPointId !== 16959 || cargoSettings.sites[kennedyStoreId].vehicleType !== 'BIKE' ||
      cargoSettings.sites[kennedyStoreId].maxLoadGrams > 50_000) {
    throw Error('La invitación y la capacidad de Cargo de Kennedy deben estar configuradas.');
  }
  return { storeId:kennedyStoreId, variantId:undefined, inviteHash, expiresAt: Date.parse(expiresAt), sku, parcel, cargoSettings, priceCOP, ownerTrial: ownerTrial === true,
    shippingOnlyTrial: shippingOnlyTrial === true,
    ...(assumedTransfer === true && { assumedTransfer: true as const }),
    autoRequestTurbo: (ownerTrial === true || shippingOnlyTrial === true || sku === kennedyCabanosSku) && autoRequestTurbo === true };
}

type Config = NonNullable<ReturnType<typeof kennedyCheckoutConfig>>;

// Only the server-confirmed purchase can opt into a booking during preparation.
// Changing configuration must not opt an older, manual order into early dispatch.
export function allowsKennedyBooking(config: Config, order: Order) {
  if (order.storeId !== config.storeId || order.kennedyCheckoutInvite !== config.inviteHash) return false;
  if (config.assumedTransfer || order.kennedyShippingTrial?.assumedTransfer || order.payment.method === 'KENNEDY_TRIAL_TRANSFER')
    return !!config.assumedTransfer && config.shippingOnlyTrial && config.autoRequestTurbo && isKennedyTrialTransfer(order);
  if (config.ownerTrial) return order.cargoTrialState === 'PENDING';
  if (!config.shippingOnlyTrial) return true;
  if (!order.kennedyShippingTrial || !order.cargoPackageCheck || order.cargoTrialState) return false;
  if (!order.kennedyAutoCargo) return true;
  return config.autoRequestTurbo && order.deliveryMode === 'TURBO' && !order.isSplitOrder &&
    !order.childShipments?.length && order.items.length === 1 && order.items[0].quantity === 1 &&
    order.kennedyShippingTrial.productId === order.items[0].productId &&
    order.payment.method === 'CASH_ON_DELIVERY' && order.payment.cashToCollect === KENNEDY_TRIAL_PRICE_COP &&
    order.totals.total === KENNEDY_TRIAL_PRICE_COP && order.totals.shipping === 0 && order.totals.tip === 0;
}

export function kennedyCabanosProduct(config: Config | undefined): Partial<Product> | undefined {
  if (config?.sku !== kennedyCabanosSku || !config.parcel) return;
  return {
    sku: kennedyCabanosSku, name: 'Cabanos · 4 unidades', brand: 'Bolt Pets',
    species: 'Otros', category: 'Snacks', requiresPrescription: false, storageCondition: 'TEMPERATURA_AMBIENTE',
    temperatureColdChain: false, price: config.priceCOP, presentation: 'Paquete de 4 unidades',
    weightKg: config.parcel.weightGrams / 1000, image: '', description: 'Paquete de cuatro cabanos para la prueba interna de Kennedy.',
    stockByStore: { [kennedyStoreId]: 1 }, reservedStockByStore: {}, bodegaIds: [kennedyStoreId],
    tags: ['cabanos'], status: 'INACTIVE',
    presentaciones: [{ varianteId: 'var-ken-cabanos-4u', nombre: 'Paquete de 4 unidades', sku: kennedyCabanosSku,
      foto: '', bodegaIds: [kennedyStoreId], transport: config.parcel }],
  };
}

// Project verified pilot rows for an authenticated invitation only. Preserve zero-price
// slots and their positions because the first presentation owns the original product ID.
export function shippingTrialCatalog(catalog: Product[]): Product[] {
  const offer = { price: KENNEDY_TRIAL_PRICE_COP, originalPrice: undefined, discountPercent: undefined };
  return catalog.map(product => product.price > 0 ? {
    ...product, ...offer, unitPriceText: undefined, isLightningDeal: false,
    presentaciones: product.presentaciones?.map(v => (v.price ?? 0) > 0 ? { ...v, ...offer } : v),
  } : product);
}

// Availability only. The dispatch worker can book only after the order and stock reservation commit.
export async function checkKennedyTurbo(
  provider: Pick<DispatchProvider, 'quote'>,
  shipment: ProviderShipmentContext,
  cashCOP: number,
  budgetCOP: number,
  storeId: string = kennedyStoreId,
  checkoutSession?: string,
  onAccepted?: (costCOP:number, expiresAt:number)=>void,
) {
  const offer = await provider.quote({
    // Each buyer has a separate quote quota. This identifier never enters the Cargo payload.
    dispatchId: checkoutSession ? 'PREFLIGHT-' + hash(checkoutSession) : storeId + '-PREFLIGHT',
    storeId, mode: 'TURBO', cashCOP, shipment,
  }).catch(() => null);
  if (!offer || offer.simulation || (cashCOP > 0 && !offer.canCollectCash) || !(offer.expiresAt > Date.now()) ||
      !Number.isSafeInteger(offer.costCOP) || offer.costCOP <= 0) {
    return { code: 'KENNEDY_CARGO_UNAVAILABLE', error: 'Rappi Cargo no confirmó la disponibilidad. No se creó el pedido. Intenta de nuevo en un minuto.' };
  }
  if (!(offer.costCOP <= budgetCOP)) {
    return { code: 'KENNEDY_CARGO_PRICE', error: 'El envío supera el presupuesto disponible. No se creó el pedido.' };
  }
  const eta = offer.deliveryEtaSeconds;
  if (typeof eta !== 'number' || !(eta > 0 && eta <= TURBO_PICKUP_MINUTES * 60)) {
    return { code: 'KENNEDY_CARGO_TIME', error: 'Rappi Cargo no confirmó el tiempo de entrega Turbo. No se creó el pedido.' };
  }
  onAccepted?.(offer.costCOP,offer.expiresAt);
}

function validCode(config: Config, code: unknown) {
  return Date.now() < config.expiresAt && typeof code === 'string' && /^[A-Za-z0-9_-]{32,64}$/.test(code) &&
    timingSafeEqual(Buffer.from(hash(code), 'hex'), Buffer.from(config.inviteHash, 'hex'));
}

export function clearKennedyCheckout(res: import('express').Response) {
  res.clearCookie(cookie, { httpOnly: true, secure: true, sameSite: 'strict', path: '/' });
}

export function hasKennedyCheckout(config: Config | undefined, req: Request) {
  if (!config || !req.secure) return false;
  const entries = (req.get('Cookie') ?? '').split(';').map(value => value.trim()).filter(value => value.startsWith(cookie + '='));
  return entries.length === 1 && validCode(config, entries[0].slice(cookie.length + 1));
}

export function mountKennedyCheckout(app: Express, config: Config, consumed: () => boolean = () => false) {
  const entry = config.storeId === 'HUB_ALAMOS' ? '/piloto-7' : path;
  if (entry !== path) app.get('/piloto-7.js', (_req, res) => {
    res.set('Cache-Control','no-store').type('js').send(`
      const code = location.hash.slice(1);
      history.replaceState(null, '', location.pathname);
      const form = document.querySelector('form');
      if (/^[A-Za-z0-9_-]{32,64}$/.test(code)) {
        form.elements.namedItem('code').value = code;
        form.hidden = false;
      } else {
        document.querySelector('[role=status]').textContent = 'Abre el enlace completo de tu invitación.';
      }
    `);
  });
  app.get(entry, (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!req.secure || Date.now() >= config.expiresAt) return res.status(404).end();
    if (consumed()) return res.status(409).type('text').send('Esta prueba ya se utilizó. Consulta el pedido en Bolt Cliente.');
    if (entry !== path) return res.set({'Referrer-Policy':'same-origin','X-Robots-Tag':'noindex, nofollow',
      'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"})
      .type('html').send(`<!doctype html><html lang="es"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1"><title>BOLT · Engativá</title>
      <main style="font:18px/1.5 system-ui;max-width:26rem;margin:10vh auto;padding:24px;color:#152037">
      <strong style="color:#c60017">BOLT PETS · PILOTO 7</strong><h1>Entrega en Engativá</h1>
      <p>Una unidad desde Álamos. Envío Turbo gratis. Transferencia de prueba por $1.000. No transfieras dinero. Pagas $0 al recibir.</p>
      <p>Solo al confirmar el pedido se solicitará un repartidor real. No hay cancelación automática.</p>
      <p role="status"></p><form hidden method="post" action="/piloto-7"><input type="hidden" name="code">
      <button style="border:0;border-radius:18px;background:#ce001c;color:white;font:inherit;font-weight:bold;padding:14px;width:100%">Entrar a BOLT Cliente</button>
      </form></main><script src="/piloto-7.js"></script></html>`);
    res.type('html').send(`<!doctype html><html lang="es"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1"><title>Bolt Pets · Prueba Kennedy</title>
      <style>body{font:16px/1.5 system-ui;background:#f7f8fc;color:#17223a;margin:0}main{max-width:25rem;margin:6vh auto;padding:24px}h1{font-size:1.65rem;line-height:1.2}p{color:#46556b}label{font-weight:600}input,button{font:inherit;box-sizing:border-box;padding:14px;border:1px solid #c6cdd5;width:100%;border-radius:16px;margin:8px 0 16px}button{background:#c60017;font-weight:700;color:white;border:0}a{color:#ab0016}</style>
      <main><strong style="color:#c60017">BOLT PETS · KENNEDY</strong>
      <h1>${config.ownerTrial ? 'Prueba de pedido con Rappi Cargo' : 'Prueba interna de Bolt Pets en Kennedy'}</h1>
      ${config.ownerTrial ? '<p>Elige una unidad disponible y una dirección Turbo de Kennedy. Al tocar «Enviar prueba a Rappi» se creará una orden real y BOLT pedirá cancelarla de inmediato. Puede haber un costo si Cargo ya asignó un repartidor.</p>' : ''}
      ${config.assumedTransfer ? `<p>Transferencia de prueba por ${formatCOP(KENNEDY_TRIAL_PRICE_COP)}. Consideramos el pago recibido para este envío. No hagas una transferencia. El envío es gratis y no pagas nada al recibir.</p><p>Elige una unidad con entrega Turbo desde Kennedy. Es una entrega real sin cancelación automática.</p>`
        : config.shippingOnlyTrial ? `<p>Elige una unidad con entrega Turbo desde Kennedy. El envío es gratis. Pagas ${formatCOP(KENNEDY_TRIAL_PRICE_COP)} en efectivo al recibir. Es una entrega real sin cancelación automática.</p>` : ''}
      ${config.shippingOnlyTrial && config.autoRequestTurbo ? '<p>Al confirmar, BOLT pedirá un repartidor a Rappi Cargo mientras Kennedy prepara tu pedido.</p>' : ''}
      <form method="post"><label>Código de acceso <input name="code" type="password" required autocomplete="off"></label>
      <button type="submit">Abrir Bolt Cliente</button></form><a href="/">Volver a la tienda</a></main></html>`);
  });
  app.post(entry, urlencoded({ extended: false, limit: '1kb', parameterLimit: 1 }), (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!req.secure || !validCode(config, req.body?.code)) return res.status(403).type('text').send('Código inválido o vencido.');
    if (consumed()) return res.status(409).type('text').send('Esta prueba ya se utilizó. Consulta el pedido en Bolt Cliente.');
    res.cookie(cookie, req.body.code, { maxAge: config.expiresAt - Date.now(), httpOnly: true, secure: true, sameSite: 'strict', path: '/' });
    res.redirect(303, config.shippingOnlyTrial ? '/?prueba=solo-envio' : config.ownerTrial ? '/?prueba=kennedy' : '/');
  });
}
