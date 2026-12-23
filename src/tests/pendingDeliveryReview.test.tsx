import {PushNotificationService} from '../lib/notifications';
import {buildCustomerTracking} from '../lib/customerTracking';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup as render} from 'react-dom/server';
import {CartDrawer} from '../components/customer/CartDrawer';
import {CheckoutModal} from '../components/customer/CheckoutModal';
import {PendingDeliveryReceipt} from '../components/customer/PendingDeliveryReceipt';
import {OfficialCargoTracking} from '../components/customer/OfficialCargoTracking';
import {OrderConfirmation} from '../components/customer/OrderConfirmation';
import {OrderHistoryModal} from '../components/customer/OrderHistoryModal';
import {OrderDeliveryTime} from '../components/customer/OrderDeliveryTime';
import type {CustomerTrackingTiming} from '../types/customerTracking';
import {formatCOP} from '../lib/formatters';
import {getCheckoutPreviewOrder} from '../lib/checkoutPreview';
import {fixtureProduct,fixtureConfig,fixtureDrivers} from './transportFixtures';
import {INITIAL_STORES} from '../data/seedData';
import {evaluateDeliveryQuote} from '../lib/deliveryService';
import {DELIVERY_DATA_UNAVAILABLE,REVIEW_MESSAGE} from '../lib/checkoutReadiness';
import {pendingDeliveryOrder} from '../lib/pendingDeliveryOrder';
const official = (url?: string) => render(<OfficialCargoTracking url={url} />);
assert.equal(official(), '');
assert.equal(official('https://untrusted.invalid/eta/abcd'), '');
const trackingFrame = official('https://cargo-tracking.rappi.com.co/eta/' + 'a'.repeat(18));
assert.doesNotMatch(trackingFrame, /<iframe|aria-pressed/);
assert.match(trackingFrame, /<a [^>]*rel="noopener noreferrer"[^>]*target="_blank"/);
assert.match(trackingFrame, /referrerPolicy="no-referrer"/i);
assert.match(trackingFrame, /Ver en Rappi/);
const product=fixtureProduct('REVIEW-15KG',15000);delete product.transport;
const destination={address:'Calle 3 #78-20, Kennedy',coordinates:{lat:4.6365,lng:-74.1448},municipality:'Bogotá',locality:'Kennedy'};
const quote=evaluateDeliveryQuote({destination,items:[{productId:product.id,quantity:2}]},INITIAL_STORES,[product],[],{config:fixtureConfig(),drivers:fixtureDrivers,orders:[]});
assert.equal(quote.reasonCode,'TRANSPORT_DATA_PENDING');assert.equal(quote.transportPlan?.feasible,false);quote.reviewRequestToken='isolated-receipt-token';quote.message=REVIEW_MESSAGE;
const props={cartItems:[{product,quantity:2}],currentStore:INITIAL_STORES[0],isOpen:true,onClose:()=>{},deliveryQuote:quote};
const cart=render(<CartDrawer {...props} onUpdateQuantity={()=>{}} onClearCart={()=>{}} onProceedToCheckout={()=>{}}/>);
assert.ok(cart.includes(DELIVERY_DATA_UNAVAILABLE));assert.ok(!cart.includes(REVIEW_MESSAGE));assert.equal(cart.split('¡GRATIS!').length-1,1,'Only service is free; transport remains unconfirmed');assert.match(cart,/>Continuar con el pedido</);assert.ok(!/<button[^>]* disabled=""[^>]*>[^]*?Continuar con el pedido/.test(cart));
const checkout=render(<CheckoutModal {...props} customerAddress={destination.address} customerCoordinates={destination.coordinates} onOrderSuccess={()=>{}}/>);
assert.ok(checkout.includes(DELIVERY_DATA_UNAVAILABLE));assert.doesNotMatch(checkout,/Enviar solicitud sin cobro|~25/);assert.match(checkout,/name="paymentMethod"/);assert.equal(checkout.split('¡GRATIS!').length-1,1,'Only service is free');
assert.match(checkout,/<button type="submit" disabled=""[^>]*><span>Confirmar pedido<\/span>/);
const checkoutPage=render(<CheckoutModal {...props} asPage customerAddress={destination.address} customerCoordinates={destination.coordinates} onOrderSuccess={()=>{}}/>);
assert.match(checkoutPage,/<main[^>]*aria-labelledby="checkout-heading"/);
assert.match(checkoutPage,/<button type="submit" disabled=""[^>]*><span>Confirmar pedido<\/span>/);
assert.match(checkoutPage,/Total estimado.*Pagas en efectivo al recibir.*Próximamente podrás pagar en línea con Wompi/);
assert.doesNotMatch(checkoutPage,/Enviar solicitud sin cobro|~\d+ min|value="WOMPI_/);
const receipt=pendingDeliveryOrder({items:[{productId:product.id,quantity:2,price:product.price,name:product.name,presentation:product.presentation,sku:product.sku,brand:product.brand,image:product.image,weightKg:15,requiresPrescription:false}],customer:{name:'Fixture',phone:'0000000000',email:'fixture@example.invalid',isGuest:true},address:{...destination,details:'',porteriaPolicy:'DEJAR_EN_PORTERIA'},store:INITIAL_STORES[0],creationRequestId:'fixture',creationRequestFingerprint:'fixture'});
assert.equal(receipt.fulfillmentStatus,'PENDIENTE_CONFIRMACION');assert.equal(receipt.payment.status,'PENDIENTE');assert.equal(receipt.payment.cashToCollect,0);assert.equal(receipt.deliveryMode,undefined);assert.equal(receipt.transportLoad,undefined);assert.equal(receipt.childShipments,undefined);
const html=render(<PendingDeliveryReceipt order={receipt} onBack={()=>{}} onRefresh={()=>{}} onCancel={()=>{}} cancelling={false} error={null}/>);assert.ok(!html.includes(receipt.secretDeliveryCode));assert.match(html,/Solicitud recibida/);assert.ok(!html.includes('0 kg'));
assert.match(html,/Pendiente de confirmación/);
assert.ok(html.includes(destination.address));
console.log('PASS checkout is accessible and waits for a valid quote; historical receipts remain private.');

const actions={onTrack:()=>{},onContinue:()=>{}};
const pendingSummary=render(<OrderConfirmation order={receipt} {...actions}/>);
assert.match(pendingSummary,/Recibimos tu pedido/);
assert.match(pendingSummary,/Subtotal de productos/);
assert.match(pendingSummary,/Total final.*Por confirmar/);
assert.match(pendingSummary,/Sin cobro por ahora/);
assert.match(pendingSummary,/Ver mi pedido/);
assert.doesNotMatch(pendingSummary,/Pedido confirmado|Entrega programada|Tiempo estimado|Gratis/);

const confirmedSummary=render(<OrderConfirmation order={getCheckoutPreviewOrder('confirmado')} {...actions}/>);
assert.match(confirmedSummary,/Pedido confirmado/);
assert.match(confirmedSummary,/Total del pedido/);
assert.match(confirmedSummary,/Entrega programada/);
assert.match(confirmedSummary,/Pendiente · Pago contra entrega/);
assert.doesNotMatch(confirmedSummary,/Costo y horario por confirmar/);
console.log('PASS post-checkout receipt distinguishes confirmed delivery with cash on delivery from an uncharged request.');

const simulatedOrder=getCheckoutPreviewOrder('confirmado');
const reviewOrder = {
  ...receipt, ...simulatedOrder, deliveryReview: undefined,
  fulfillmentStatus: 'EN_CAMINO' as const, cargoStatus: 'PENDIENTE_REVISION' as const,
};
const reviewSummary = render(<OrderConfirmation order={reviewOrder} {...actions}/>);
assert.match(reviewSummary, /Pendiente de revisión/);
assert.match(reviewSummary, /verificando el cierre de la entrega con Rappi Cargo/);
assert.match(reviewSummary, /Recaudo por verificar/);
assert.doesNotMatch(reviewSummary, /Pago contra entrega|Tiempo Turbo|Pedido entregado|Pedido cancelado|Incidencia|aviso directo/i);
const deliveredSummary = render(<OrderConfirmation order={{...reviewOrder, cargoStatus: 'ENTREGADO'}} {...actions}/>);
assert.match(deliveredSummary, /Pedido entregado/);
assert.match(deliveredSummary, /Recaudo por verificar/);
assert.doesNotMatch(deliveredSummary, /Pago aprobado|Pago contra entrega|aviso directo/i);
const history = render(<OrderHistoryModal isOpen orders={[reviewOrder]} products={[]} onClose={()=>{}} onReorder={()=>{}} onViewOrderTracking={()=>{}} />);
assert.match(history, /Pendiente de revisión/);
assert.match(history, /Ver seguimiento/);
assert.doesNotMatch(history, /En camino|Con incidencia|Pedir de nuevo|aviso directo/i);
const simulatedSummary=render(<OrderConfirmation order={{...simulatedOrder,demoCustomerCheckout:true,payment:{...simulatedOrder.payment,cashToCollect:0}}} {...actions}/>);
assert.match(simulatedSummary,/Pedido de prueba sin cobro/);
assert.match(simulatedSummary,/Total de prueba/);
assert.ok(simulatedSummary.includes(`Total a cobrar: ${formatCOP(0)}`));
assert.match(simulatedSummary,/Ver mi pedido/);
assert.doesNotMatch(simulatedSummary,/Pago contra entrega/);
console.log('PASS simulated checkout receipt shows the actual zero collection separately from the simulated order total.');

const notifications = new PushNotificationService({ getItem: () => null, setItem: () => {} });
notifications.notifyTracking(buildCustomerTracking({ order: receipt, maxAgeSeconds: 60, simulation: true }), null);
assert.deepEqual(notifications.getNotifications(), []);

const pickedUpAt = '2026-11-25T16:30:00.000Z';
const pickup = Date.parse(pickedUpAt);
const now = pickup + 60_000;
const timing: CustomerTrackingTiming = {
  serverTime: new Date(now).toISOString(), startedAt: pickedUpAt,
  dueAt: new Date(pickup + 35 * 60_000).toISOString(), source: 'PHYSICAL_PICKUP',
  stages: { confirmedAt: '2026-11-25T16:00:00.000Z', prepStartedAt: '2026-11-25T16:00:00.000Z',
    prepCompletedAt: '2026-11-25T16:10:00.000Z', assignedAt: '2026-11-25T16:20:00.000Z',
    pickedUpAt, deliveredAt: null, cancelledAt: null },
};
for (const mode of ['TURBO', 'TURBO_DIVIDIDO', 'PROGRAMADO'] as const) {
  const reviewing = render(<OrderDeliveryTime mode={mode} status="PENDIENTE_REVISION" timing={timing} now={now} />);
  assert.equal(reviewing, '');
}
const recent = new Date(now).toISOString();
notifications.notifyTracking({
  ...buildCustomerTracking({ order: receipt, maxAgeSeconds: 60, simulation: false }),
  status: 'EN_CAMINO', cargoStatus: 'PENDIENTE_REVISION',
  timing: { ...timing, stages: { ...timing.stages, prepCompletedAt: recent, pickedUpAt: recent } },
  cargoMilestones: { arrivedAt: now, deliveredAt: now },
}, null);
assert.deepEqual(notifications.getNotifications(), []);
for (const status of ['CONFIRMADO', 'EN_ALISTAMIENTO', 'LISTO_PARA_DESPACHO', 'REPARTIDOR_ASIGNADO'] as const) {
  const waiting = render(<OrderDeliveryTime mode="TURBO" status={status} timing={timing} now={now} />);
  assert.match(waiting, /Hora estimada de llegada por confirmar/);
  assert.doesNotMatch(waiting, /<time\b|\d+:\d+/);
}
for (const mode of ['TURBO','TURBO_DIVIDIDO'] as const) {
  const running = render(<OrderDeliveryTime mode={mode} status="EN_CAMINO" timing={timing} now={now} />);
  assert.match(running, /<time\b[^>]*>34:00<\/time>/);
  assert.doesNotMatch(running, /desde la recogida/);
  const missing = { ...timing, stages: { ...timing.stages, pickedUpAt: null } };
  const legacy = render(<OrderDeliveryTime mode={mode} status="EN_CAMINO" timing={missing} now={now} />);
  assert.doesNotMatch(legacy, /<time\b|Tiempo transcurrido/);
}
for (const status of ['CANCELADO', 'ENTREGADO'] as const) {
  const stop = new Date(pickup + 30_000).toISOString();
  const stopped = { ...timing, stages: { ...timing.stages, [status === 'ENTREGADO' ? 'deliveredAt' : 'cancelledAt']: stop } };
  const finished = render(<OrderDeliveryTime mode="TURBO" status={status} timing={stopped} now={now} />);
  assert.doesNotMatch(finished, /<time\b|Tiempo estimado restante/);
  assert.match(finished, /00:30/);
}
const turboSummary = render(<OrderConfirmation order={{...simulatedOrder, deliveryMode:'TURBO', fulfillmentStatus:'EN_ALISTAMIENTO'}} {...actions} />);
assert.match(turboSummary, /Hora estimada de llegada por confirmar/);
assert.doesNotMatch(turboSummary, /<time\b|\d+:\d+/);
const scheduledTime = render(<OrderDeliveryTime mode="PROGRAMADO" status="LISTO_PARA_DESPACHO"
  timing={{...timing,source:'BOOKED_WINDOW'}} scheduledWindow={simulatedOrder.scheduledWindow} now={now} />);
assert.match(scheduledTime, /Entrega programada/);
assert.doesNotMatch(scheduledTime, /Tiempo Turbo|<time\b/);
console.log('PASS tracking UI waits for physical pickup, renders Turbo countdown only while active and keeps scheduled windows.');
