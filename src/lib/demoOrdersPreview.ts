import type { Order } from '../types';
import { buildCustomerTracking } from './customerTracking';
import { projectApprovedDemoTracking } from './demoTrackingApproval';

export const DEMO_ORDERS_PREVIEW_ID = 'DEMO-PEDIDOS-SUBA';
export const DEMO_ORDERS_PREVIEW_PATH = '/pedidos?prueba=1';

const warehouse = { id: 'HUB_SUBA', name: 'Suba', customerName: 'Bolt Pets Suba' };

// A fictitious view of the existing tracking flow. No order is written or dispatched.
export function demoOrdersPreview(now: number, startedAt = now) {
  const date = new Date(startedAt).toISOString();
  const order: Order = {
    id: DEMO_ORDERS_PREVIEW_ID,
    orderNumber: DEMO_ORDERS_PREVIEW_ID,
    createdAt: date,
    storeId: warehouse.id,
    storeName: warehouse.name,
    warehouse,
    demoTrackingPreview: true,
    customer: { name: 'Cliente de prueba', phone: '', email: '', isGuest: true },
    deliveryAddress: {
      address: 'Destino ficticio en Suba, Bogotá',
      details: '',
      porteriaPolicy: 'DEJAR_EN_PORTERIA',
      coordinates: { lat: 4.7394, lng: -74.0798 },
    },
    items: [{
      productId: 'DEMO-ALIMENTO', sku: 'DEMO-ALIMENTO', name: 'Alimento de prueba',
      brand: 'BOLT Pets', presentation: '1 kg', quantity: 1, price: 0, image: '', weightKg: 1,
      requiresPrescription: false,
    }],
    totals: { subtotal: 0, discount: 0, shipping: 0, serviceFee: 0, tip: 0, total: 0, totalWeightKg: 1 },
    payment: { method: 'CASH_ON_DELIVERY', status: 'PENDIENTE', cashToCollect: 0 },
    prescriptionReview: { status: 'NO_REQUIERE' },
    fulfillmentStatus: 'PENDIENTE_CONFIRMACION',
    secretDeliveryCode: '',
    estimatedDeliveryMinutes: 0,
    originalPromiseWindow: { start: date, end: date },
    deliveryMode: 'TURBO',
    timestamps: {},
  };
  const base = buildCustomerTracking({ order, simulation: true, maxAgeSeconds: 30, now });
  base.origin = { name: warehouse.customerName, coordinates: { lat: 4.7506, lng: -74.0862 } };
  return { order, tracking: projectApprovedDemoTracking(base, startedAt, now) };
}
