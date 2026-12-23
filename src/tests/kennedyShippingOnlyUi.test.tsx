import assert from 'node:assert/strict';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { CartDrawer } from '../components/customer/CartDrawer';
import { CheckoutModal } from '../components/customer/CheckoutModal';
import { INITIAL_STORES } from '../data/seedData';
import { visibleDeliveryCharges } from '../lib/checkoutReadiness';
import { evaluateDeliveryQuote, type DeliveryQuote } from '../lib/deliveryService';
import { formatCOP } from '../lib/formatters';
import { fixtureConfig, fixtureProduct } from './transportFixtures';

const destination = {
  address: 'Calle 3 #78-20, Kennedy', coordinates: { lat: 4.6365, lng: -74.1448 },
  municipality: 'Bogotá', locality: 'Kennedy',
};
const product = { ...fixtureProduct('KENNEDY-PRUEBA', 150), price: 1_000 };
const config = fixtureConfig();
const quote = evaluateDeliveryQuote({
  destination, items: [{ productId: product.id, quantity: 1 }], requestedMode: 'TURBO',
}, INITIAL_STORES, [product], [], { config, cargoVehicles: config.vehicles, drivers: [], orders: [] });
assert.equal(quote.assignedStoreId, 'HUB_KENNEDY');
assert.ok(quote.charges && quote.transportPlan?.feasible);
const normal = { ...quote, confirmationToken: 'fixture-normal' };
const charges = { ...quote.charges, discount: 0, shipping: 0, ownShipping: 0, externalShipping: 0, freeShippingFrom: 0, total: 1_000 };
const trial: DeliveryQuote = { ...quote, confirmationToken: 'fixture-private', shippingOnlyTrial: true, charges };
const common = { isOpen: true, onClose() {}, cartItems: [{ product, quantity: 1 }], currentStore: null, deliveryQuote: trial };
const props = { ...common, customerAddress: destination.address, customerCoordinates: destination.coordinates, onOrderSuccess() {} };
const disabled = /<button type="submit"[^>]* disabled=""/;
const checkout = render(<CheckoutModal {...props} asPage shippingOnlyIntent />);
const cart = render(<CartDrawer {...common} onUpdateQuantity={() => {}} onClearCart={() => {}} onProceedToCheckout={() => {}} />);
for (const view of [checkout, cart]) {
  assert.match(view, /Envío gratis/);
  assert.ok(view.includes(formatCOP(1_000)));
  assert.ok(!view.includes(formatCOP(quote.charges.shipping)));
  assert.doesNotMatch(view, /Descuento de prueba|pagar solo el envío|te faltan|agrega más/i);
}
assert.match(checkout, /Confirmar pedido por \$\s*1\.000/);
assert.match(checkout, /Productos del pedido/);
assert.ok(checkout.includes(product.name));
assert.match(checkout, /Pagas \$\s*1\.000 en efectivo al recibir/);
assert.match(checkout, /no se cancelará automáticamente/);
assert.doesNotMatch(checkout, disabled);
assert.doesNotMatch(checkout, /Enviar prueba a Rappi|solicitará la cancelación|Propina voluntaria|Envío Programado/);
assert.match(checkout, /antes de pedir un repartidor/);

const automatic = { ...trial, cargoDuringPreparation: true as const };
assert.deepEqual(visibleDeliveryCharges(automatic, 1_000), charges);
const parallel = render(<CheckoutModal {...props} deliveryQuote={automatic} asPage shippingOnlyIntent />);
assert.match(parallel, /Confirmar pedido por \$\s*1\.000/);
assert.match(parallel, /Envío gratis/);
assert.match(parallel, /no se cancelará automáticamente/);
assert.doesNotMatch(parallel, /antes de pedir un repartidor|Enviar prueba a Rappi/);
assert.doesNotMatch(parallel, disabled);

const prepaid = { ...automatic, assumedTransfer: true as const };
const prepaidView = render(<CheckoutModal {...props} deliveryQuote={prepaid} asPage shippingOnlyIntent />);
assert.match(prepaidView, /Transferencia de prueba · \$\s*0 al recibir/);
assert.match(prepaidView, /sin verificación bancaria/);
assert.match(prepaidView, /Confirmar pedido por \$\s*1\.000/);
assert.match(prepaidView, /value="KENNEDY_TRIAL_TRANSFER"/);
assert.match(prepaidView, /no se cancelará automáticamente/);
assert.doesNotMatch(prepaidView, /CASH_ON_DELIVERY|efectivo al recibir|contra entrega|Transferencia aprobada/i);
assert.doesNotMatch(prepaidView, disabled);
const engativa = render(<CheckoutModal {...props} deliveryQuote={{...prepaid, assignedStoreId:'HUB_ALAMOS'}} asPage shippingOnlyIntent />);
assert.match(engativa,/Prueba de entrega en Engativá/);
assert.match(engativa,/Transferencia de prueba · \$\s*0 al recibir/);
assert.doesNotMatch(engativa,/CASH_ON_DELIVERY|efectivo al recibir|Transferencia aprobada/i);
assert.doesNotMatch(engativa,disabled);
assert.equal(visibleDeliveryCharges({...automatic,assignedStoreId:'HUB_ALAMOS'},1000),undefined);
for (const broken of [{ ...prepaid, cargoDuringPreparation: undefined }, { ...prepaid, shippingOnlyTrial: undefined }]) {
  const blocked = render(<CheckoutModal {...props} deliveryQuote={broken} asPage shippingOnlyIntent />);
  assert.match(blocked, disabled);
  assert.doesNotMatch(blocked, /Confirmar pedido por/);
}

const publicView = render(<CheckoutModal {...props} deliveryQuote={normal} />);
assert.doesNotMatch(publicView, /KENNEDY_TRIAL_TRANSFER|Transferencia de prueba/);
assert.match(publicView, /value="CASH_ON_DELIVERY"/);
assert.match(publicView, /Confirmar pedido/);
assert.doesNotMatch(publicView, /Descuento de prueba|Confirmar pedido por \$\s*1\.000/);
assert.equal(visibleDeliveryCharges({ ...normal, charges: { ...normal.charges!, discount: 1 } }, 1_000), undefined);

const outdated = { ...trial, charges: { ...charges, subtotal: 1, total: 1 } };
assert.equal(visibleDeliveryCharges(outdated, 1), undefined);
assert.match(render(<CheckoutModal {...props} deliveryQuote={outdated} />), disabled);

for (const invalid of [
  { ...trial, confirmationToken: undefined }, { ...trial, cargoOwnerTest: true as const },
  { ...automatic, cargoOwnerTest: true as const }, { ...automatic, assignedStoreId: 'HUB_SUBA' },
  { ...trial, recommendedMode: 'PROGRAMADO' as const },
  { ...trial, transportPlan: { ...quote.transportPlan, shipments: [] } },
  ...[{ discount: 1 }, { discount: undefined }, { discount: 2 }, { total: 1_001 },
    { discount: 1, shipping: 10_000, total: 10_000 }, { shipping: 10_000, total: 11_000 },
    { ownShipping: 10_000 }, { externalShipping: 10_000 },
    { shipping: 0, total: 0 }, { shipping: 1.5, total: 1.5 }, { serviceFee: 1 }].map(change =>
    ({ ...trial, charges: { ...charges, ...change } })),
]) {
  assert.equal(visibleDeliveryCharges(invalid, 1_000), undefined);
  assert.match(render(<CheckoutModal {...props} deliveryQuote={invalid} />), disabled);
}

for (const change of [
  { shippingOnlyIntent: true, deliveryQuote: normal },
  { shippingOnlyIntent: true, deliveryQuote: null },
  { shippingOnlyIntent: true, deliveryQuote: { ...normal, cargoOwnerTest: true as const } },
  { cargoTrialIntent: true }, { demoCashReview: true },
  { cartItems: [{ product, quantity: 2 }] },
  { cartItems: [{ product: { ...product, id: 'OTHER-SKU' }, quantity: 1 }] },
  { cartItems: [{ product: { ...product, requiresPrescription: true }, quantity: 1 }] },
  { cartItems: [{ product: { ...product, temperatureColdChain: true }, quantity: 1 }] },
]) {
  const blocked = render(<CheckoutModal {...props} {...change} />);
  assert.match(blocked, disabled);
  assert.doesNotMatch(blocked, /Confirmar pedido por|Enviar prueba a Rappi/);
}
console.log('PASS Kennedy · Envío gratis por una compra de $1.000, vigencia, producto y separación de modalidades.');
