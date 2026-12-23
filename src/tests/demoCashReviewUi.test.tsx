import assert from 'node:assert/strict';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { CheckoutModal } from '../components/customer/CheckoutModal';
import { OrderConfirmation } from '../components/customer/OrderConfirmation';
import { CargoTrialReceipt } from '../components/customer/OrderTracking';
import { INITIAL_ORDERS, INITIAL_STORES } from '../data/seedData';
import { getCheckoutPreviewOrder } from '../lib/checkoutPreview';
import { cashReviewContext, cashReviewProduct, cashReviewStores } from '../lib/demoCashReview';
import { evaluateDeliveryQuote } from '../lib/deliveryService';
import { enrichDestination } from '../lib/serverGeography';
import { formatCOP } from '../lib/formatters';
import { saleVariant } from '../lib/variantCommerce';
import { fixtureConfig } from './transportFixtures';

const product = cashReviewProduct();
const cart = [{ product: saleVariant(product, product.id), quantity: 1 }];
const items = [{ productId: product.id, quantity: 1 }];
const stores = cashReviewStores(INITIAL_STORES);
assert.equal(stores.length, 3);
const transport = cashReviewContext(INITIAL_STORES, { config: fixtureConfig(), orders: [], drivers: [] });
for (const store of stores) {
  for (const mode of ['TURBO','PROGRAMADO'] as const) {
    const request = { destination: enrichDestination(store.destination), items, requestedMode: mode };
    let quote = evaluateDeliveryQuote(request, INITIAL_STORES, [product], [], transport);
    const slot = mode === 'PROGRAMADO' ? quote.scheduledSlots.find(s => !s.cutoffPassed && s.availableCapacity > 0) : undefined;
    if (mode === 'PROGRAMADO') {
      assert.ok(slot, store.id + ' debe contar con una franja de prueba.');
      quote = evaluateDeliveryQuote({...request, scheduledWindow: slot}, INITIAL_STORES, [product], [], transport);
    }
    assert.equal(quote.assignedStoreId, store.id);
    assert.equal(quote.recommendedMode, mode);
    assert.ok(quote.basketValidated);
    const props = { isOpen: true, onClose() {}, currentStore: null, cartItems: cart, deliveryQuote: quote,
      customerAddress: store.destination.address, customerCoordinates: store.destination.coordinates,
      onOrderSuccess() {}, selectedMode: mode, selectedScheduledWindow: slot };
    // The HTTP handler adds a token only after validating a complete quote.
    const pending = render(<CheckoutModal {...props} demoCashReview />);
    assert.match(pending, /<button type="submit"[^>]* disabled=""/);
    const confirmed = { ...quote, confirmationToken: 'fixture-cash-quote' };
    const view = render(<CheckoutModal {...props} deliveryQuote={confirmed} demoCashReview />);
    assert.ok(view.includes('Recaudo $0') && view.includes('Total de prueba:'));
    assert.ok(view.includes('checkout@rdi.invalid') && view.includes(store.destination.address));
    assert.ok(view.includes('Efectivo contra entrega'));
    const paymentOptions = view.match(/<input[^>]*name="paymentMethod"[^>]*>/g) ?? [];
    assert.equal(paymentOptions.length, 1);
    assert.match(paymentOptions[0], /value="CASH_ON_DELIVERY"/);
    assert.match(paymentOptions[0], /checked=""/);
    assert.doesNotMatch(view, /PSE|Bancolombia|Enviar solicitud/);
    assert.match(view, /<button type="submit"[^>]*><span>Confirmar pedido<\/span>/);
    assert.doesNotMatch(view, /<button type="submit"[^>]* disabled=""/);
    assert.ok(view.includes('Entrega Turbo') && view.includes('Envío Programado'));
    const regular = render(<CheckoutModal {...props} />);
    assert.doesNotMatch(regular, /solicitará un repartidor|Enviar prueba a Rappi/);
    const trialQuote = { ...confirmed, cargoDuringPreparation: true as const, cargoOwnerTest: true as const };
    const trial = render(<CheckoutModal {...props} asPage deliveryQuote={trialQuote} />);
    if (mode === 'TURBO' && store.id === 'HUB_KENNEDY') {
      const auto = render(<CheckoutModal {...props} deliveryQuote={{...confirmed, cargoDuringPreparation:true}} />);
      assert.match(auto, /Al confirmar, BOLT solicitará un repartidor de Rappi Cargo/);
      assert.doesNotMatch(auto, /Enviar prueba a Rappi/);
      assert.match(trial, /orden real en Rappi Cargo/);
      assert.match(trial, /cuando el estado de la orden lo permita/);
      assert.match(trial, /Puede haber cargos/);
      assert.match(trial, /podría rechazar la cancelación/);
      assert.match(trial, /<button type="submit"[^>]*><span>Enviar prueba a Rappi/);
      assert.doesNotMatch(trial, /<button type="submit"[^>]* disabled=""|Confirmar pedido|Propina voluntaria|Envío Programado|Recaudo \$0/);
      // A fresh page can receive a perfectly valid regular quote after the
      // HttpOnly invitation expires. The tab's local guard must veto that sale.
      const expired = render(<CheckoutModal {...props} asPage cargoTrialIntent deliveryQuote={confirmed} />);
      assert.match(expired, /La prueba está bloqueada/);
      assert.match(expired, /<button type="submit"[^>]* disabled=""/);
      assert.doesNotMatch(expired, /Confirmar pedido/);
      for (const changes of [
        { cartItems: [{ ...cart[0], quantity: 2 }] },
        { cartItems: [{ ...cart[0], product: { ...cart[0].product, temperatureColdChain: true } }] },
        { cartItems: [{ ...cart[0], product: { ...cart[0].product, requiresPrescription: true } }] },
        { deliveryQuote: { ...trialQuote, confirmationToken: undefined } },
      ]) {
        const blocked = render(<CheckoutModal {...props} deliveryQuote={trialQuote} {...changes} />);
        assert.match(blocked, /<button type="submit"[^>]* disabled=""/);
        assert.doesNotMatch(blocked, /Confirmar pedido/);
      }
    } else {
      assert.match(trial, /<button type="submit"[^>]* disabled=""/);
    }
    assert.ok(!regular.includes('checkout@rdi.invalid') && !regular.includes('Recaudo $0'));
    const order = getCheckoutPreviewOrder('confirmado');
    const receipt = render(<OrderConfirmation order={{...order, storeName: store.name, demoCustomerCheckout: true,
      deliveryMode: mode, scheduledWindow: slot, payment: {...order.payment, cashToCollect: 0}}} onContinue={() => {}} onTrack={() => {}} />);
    assert.ok(receipt.includes(store.name) && receipt.includes('Total a cobrar: ' + formatCOP(0)));
    console.log('PASS', store.id, mode, 'checkout en efectivo y comprobante de simulación');
  }
}

for (const [cargoTrialState, fulfillmentStatus, expected] of [
  ['PENDING', 'EN_ALISTAMIENTO', /Esperando respuesta de Rappi Cargo/],
  ['REQUESTED', 'EN_ALISTAMIENTO', /Cancelación solicitada/],
  ['REVIEW', 'EN_CAMINO', /antes de volver a intentarlo/],
  ['REVIEW', 'CANCELADO', /Compra cancelada en BOLT/],
  ['CANCELLED', 'EN_CAMINO', /Cancelación confirmada por Rappi/],
] as const) {
  const order = { ...INITIAL_ORDERS[0], cargoTrialState, fulfillmentStatus };
  const view = render(<CargoTrialReceipt order={order} embedded stale={false} onBack={() => {}} onRefresh={() => {}} />);
  assert.match(view, expected);
  assert.doesNotMatch(view, /Cancelar pedido|en camino|Prueba sin cobro/i);
  if (cargoTrialState === 'PENDING') assert.match(view, /La orden puede seguir activa.*Revisa la orden en Rappi Cargo/);
  if (cargoTrialState !== 'CANCELLED') assert.doesNotMatch(view, /Cancelación confirmada por Rappi/);
}
console.log('PASS Kennedy · Prueba real, límites del carrito y estados de cancelación');
