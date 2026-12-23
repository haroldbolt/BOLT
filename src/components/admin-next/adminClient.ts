import { firstPartySessions } from '../../lib/browserSessionPolicy';
import { backendFetch, isBoltSplitDeployment } from '../../lib/backendRequest';
import { AdminRequestError, adminSetupState } from '../../lib/adminAccessStatus';
export { AdminRequestError } from '../../lib/adminAccessStatus';
import type { operationalMetrics } from '../../lib/operationalMetrics';
import type { createServiceMonitoring } from '../../lib/serviceMonitoring';
import type { DeliveryQuote } from '../../lib/deliveryService';
import type { BoltAdminSalesReport, SalesPeriod } from '../../lib/boltAdminSales';
import type { ChildShipment, Order } from '../../types';
import type { CargoDeliveryStatus, CustomerTrackingTiming } from '../../types/customerTracking';
import type { AdminShipmentTimes } from '../../lib/adminShipmentTimes';

type ServiceSnapshot = ReturnType<ReturnType<typeof createServiceMonitoring>['snapshot']>;
export type ServiceDrillReport = Awaited<ReturnType<typeof import('../../../deployment/availability-drill.mjs').runAvailabilityDrill>>;

export interface ServiceReport {
  demoDrillAvailable?: boolean;
  service: Omit<ServiceSnapshot, 'geocoding'> & {geocoding?: ServiceSnapshot['geocoding']};
  operations: ReturnType<typeof operationalMetrics>;
}

export interface AdminActor {
  id: string;
  rotationRecommended?: boolean;
  name: string;
  role: 'COORDINACION' | 'SEDE';
  storeIds: string[];
  canConfirm: boolean;
  canAdjustInventory: boolean;
  canAdjustPrices: boolean;
}

export interface AdminMfaChallenge {
  challenge: string;
  stage: 'enroll' | 'verify' | 'email';
  ticketRequired: boolean;
  expiresAt: string;
}

export interface StaffSignIn {
  token?: string;
  user: { id: string; name: string; rotationRecommended?: boolean };
  backupCodes?: string[];
}

export type StaffSignInResult = StaffSignIn | { mfa: AdminMfaChallenge };

export interface AdminSession {
  demoNavigation?: { recovery: boolean };
  mfaRequired?: boolean;
  mfaMethod?: 'email';
  mode: 'demo' | 'live';
  actor: AdminActor | null;
  stores: { id: string; name: string }[];
  profiles: { id: string; name: string; role: AdminActor['role']; storeId?: string }[];
}

export type AdminOrder = Pick<Order, 'id' | 'orderNumber' | 'purchaseCode' | 'createdAt' | 'storeId' | 'storeName' |
  'cargoPackageCheck' | 'cargoTrialState' | 'fulfillmentStatus' | 'deliveryMode' | 'scheduledWindow' | 'items' | 'totals' | 'timestamps' | 'isSplitOrder' | 'statusHistory'> & {
  deliveryReview?: Pick<NonNullable<Order['deliveryReview']>, 'status' | 'requestedAt' | 'requestedMode' | 'confirmedAt' | 'reasonCode'>;
  customer?: Pick<Order['customer'], 'name' | 'phone' | 'email'>;
  deliveryAddress?: Pick<Order['deliveryAddress'], 'address' | 'details' | 'locality'>;
  payment?: Pick<Order['payment'], 'status' | 'method' | 'cashToCollect'>;
  demoCashCheckout?: boolean;
  preparationStartsAt?: string;
  timing?: CustomerTrackingTiming;
  shipmentTimes?: AdminShipmentTimes;
  cargoStatus?: CargoDeliveryStatus;
  childShipments?: Array<Pick<ChildShipment, 'shipmentId' | 'shipmentIndex' | 'fulfillmentStatus'> & {
    timing?: CustomerTrackingTiming;
    shipmentTimes?: AdminShipmentTimes;
    cargoStatus?: CargoDeliveryStatus;
    items: Array<Pick<Order['items'][number], 'productId' | 'name' | 'presentation' | 'quantity'>>;
  }>;
  demoCustomerCheckout?: boolean;
  dispatch?: { id: string; code: string; providerId?: string; status: string; driverName?: string; cargoWebhookReceivedAt?: number };
  demoReadOnly?: boolean;
  demoCanPrepare?: boolean;
  canSimulateDelivery?: boolean;
};

export type InventoryScope = 'store' | 'catalog';

export interface InventoryItem extends PriceItem {
  deliveryReviewRequired?: boolean;
  catalogReference?: import('../../types').VariantReference;
  image: string;
  storeId: string | null;
  assignedToStore: boolean;
  stock: number;
  reserved: number;
  available: number;
  countedAt: string | null;
  demoReadOnly?: boolean;
  canSimulateDelivery?: boolean;
  canEditStock: boolean;
  canEditPrice: boolean;
  canEditPhoto: boolean;
}

export interface InventoryAdjustment {
  id: string;
  timestamp: string;
  name: string;
  sku: string;
  presentation: string;
  before: number;
  after: number;
  reason: string;
  actorName: string;
}

export interface PriceItem {
  productId: string;
  variantId: string;
  name: string;
  brand: string;
  sku: string;
  presentation: string;
  status?: string;
  price: number;
  originalPrice: number | null;
  revision: string;
}

export interface PriceAdjustment {
  productId: string;
  variantId: string;
  expectedRevision: string;
  regularPriceCOP: number;
  promoPriceCOP: number | null;
  reason: string;
}

export interface InventoryPhotoSources {
  productImage: string;
  variantImage: string | null;
  gallery: string[];
}

export type InventoryPhotoTarget = 'product' | 'variant';

export type NewInventoryPhoto = { dataUrl: string; filename: string };
export type InventoryGalleryPhoto = { url: string } | NewInventoryPhoto;

export type InventoryPhotoUpdate = {
  productId: string;
  variantId: string;
  expectedImage: string;
} & ({ target: 'variant' } & NewInventoryPhoto | {
  target: 'product';
  expectedGallery: string[];
  photos: InventoryGalleryPhoto[];
});

const sessionTokenKey = 'bolt_admin_next_token';

export function readAdminToken() {
  if (firstPartySessions()) return null;
  try { return sessionStorage.getItem(sessionTokenKey); } catch { return null; }
}

export function storeAdminToken(token: string | null) {
  if (firstPartySessions()) return;
  try {
    if (token) sessionStorage.setItem(sessionTokenKey, token);
    else sessionStorage.removeItem(sessionTokenKey);
  } catch { /* The current page can still hold the session in memory. */ }
}

async function request<T>(url: string, token: string | null, options: { body?: unknown; signal?: AbortSignal; method?: 'POST' | 'PUT'; setupToken?: string } = {}): Promise<T> {
  const headers = new Headers({ Accept: 'application/json' });
  if (token && !firstPartySessions()) headers.set('Authorization', `Bearer ${token}`);
  if (options.body !== undefined) headers.set('Content-Type', 'application/json');
  if (options.setupToken) headers.set('X-Bolt-Admin-Setup-Token', options.setupToken);
  const response = await backendFetch(url, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'), headers,
    mode: isBoltSplitDeployment() ? 'cors' : 'same-origin', credentials: 'same-origin',
    cache: 'no-store', redirect: 'error', signal: options.signal,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || (result === null && response.status !== 204)) {
    throw new AdminRequestError(typeof result?.error === 'string' ? result.error : 'No se pudo completar la consulta.', response.status, result?.code);
  }
  return result as T;
}

const apiBase = '/api/v1';
const base = `${apiBase}/bolt-admin`;
const orderPath = (orderId: string) => `${base}/orders/${encodeURIComponent(orderId)}`;

export const boltAdmin = {
  observability: (token: string, signal: AbortSignal) => request<ServiceReport>(`${apiBase}/admin/observability`, token, { signal }),
  runAlertDrill: (token: string, signal: AbortSignal) => request<ServiceDrillReport>(
    `${apiBase}/admin/observability/drill`, token, { method: 'POST', signal },
  ),
  session: (token: string | null, signal?: AbortSignal) => request<AdminSession>(`${base}/session`, token, { signal }),
  authStatus: async (signal?: AbortSignal) => adminSetupState(await request('/api/v1/auth/status', null, { signal })),
  setup: (name: string, email: string, password: string, setupToken: string) => request<StaffSignInResult>(
    '/api/v1/auth/setup-admin', null, { body: { name, email, password }, setupToken },
  ),
  login: (email: string, password: string) => request<StaffSignInResult>('/api/v1/auth/login', null, { body: { email, password } }),
  beginEnrollment: (challenge: string, ticket: string, signal: AbortSignal) =>
    request<{ secret: string; otpauthUri: string }>(`${apiBase}/auth/mfa/enroll`, null, { body: { challenge, ticket }, signal }),
  verifyMfa: (challenge: string, code: string, signal: AbortSignal) =>
    request<StaffSignInResult>(`${apiBase}/auth/mfa/verify`, null, { body: { challenge, code }, signal }),
  verifyEmailCode: (challenge: string, code: string, signal: AbortSignal) =>
    request<StaffSignIn>(`${apiBase}/auth/mfa/email/verify`, null, { body: { challenge, code }, signal }),
  resendEmailCode: (token: string | null, challenge: string, signal: AbortSignal) =>
    request<{ mfa: AdminMfaChallenge }>(`${apiBase}/auth/mfa/email/resend`, token, { body: { challenge }, signal }),
  startEmailStepUp: (token: string, signal: AbortSignal) =>
    request<{ mfa: AdminMfaChallenge }>(`${apiBase}/auth/mfa/email/step-up/start`, token, { body: {}, signal }),
  verifyEmailStepUp: (token: string, challenge: string, code: string, signal: AbortSignal) =>
    request<void>(`${apiBase}/auth/mfa/email/step-up/verify`, token, { body: { challenge, code }, signal }),
  stepUp: (token: string, code: string, signal: AbortSignal) =>
    request<void>(`${apiBase}/auth/mfa/step-up`, token, { body: { code }, signal }),
  regenerateBackupCodes: (token: string, signal: AbortSignal) =>
    request<{ backupCodes: string[] }>(`${apiBase}/auth/mfa/backup-codes`, token, { body: {}, signal }),
  demoLogin: (profileId: string) => request<{ token?: string; actor: AdminActor }>(`${base}/demo/session`, null, { body: { profileId } }),
  logout: (token: string | null) => request<{ ok: boolean }>(`${base}/logout`, token, { body: {} }),
  orderEvents: (token: string, storeId: string, signal: AbortSignal) => backendFetch(
    `${base}/orders/events?${new URLSearchParams({ storeId })}`, {
      headers: { Accept: 'text/event-stream', ...(!firstPartySessions() && { Authorization: `Bearer ${token}` }) },
      mode: isBoltSplitDeployment() ? 'cors' : 'same-origin', credentials: 'same-origin',
      cache: 'no-store', redirect: 'error', signal,
    },
  ),
  orders: (token: string | null, storeId: string, signal?: AbortSignal) => request<{ orders: AdminOrder[] }>(
    `${base}/orders?${new URLSearchParams({ storeId })}`, token, { signal },
  ),
  inventory: (token: string | null, storeId: string | undefined, query: string, offset: number, scope: InventoryScope, signal?: AbortSignal, deliveryReview=false) => request<{ items: InventoryItem[]; total: number; offset: number; limit: number }>(
    `${base}/inventory?${new URLSearchParams({ ...(storeId ? { storeId } : {}), query, scope, ...(deliveryReview && {deliveryReview:'1'}), offset: String(offset), limit: '40' })}`, token, { signal },
  ),
  inventoryPhoto: (token: string | null, productId: string, variantId: string, signal?: AbortSignal) => request<InventoryPhotoSources>(
    `${base}/inventory/photo?${new URLSearchParams({ productId, variantId })}`, token, { signal },
  ),
  updateInventoryPhoto: (token: string | null, update: InventoryPhotoUpdate) => request<{ image: string }>(
    `${base}/inventory/photo`, token, { method: 'PUT', body: update },
  ),
  inventoryAdjustments: (token: string | null, storeId: string, signal?: AbortSignal) => request<{ adjustments: InventoryAdjustment[] }>(
    `${base}/inventory/adjustments?${new URLSearchParams({ storeId })}`, token, { signal },
  ),
  sales: (token: string | null, storeId: string, period: SalesPeriod, signal?: AbortSignal) => request<BoltAdminSalesReport>(
    `${base}/sales?${new URLSearchParams({ storeId, period })}`, token, { signal },
  ),
  adjustPrice: (token: string | null, adjustment: PriceAdjustment) => request<{ item: PriceItem }>(
    `${base}/prices`, token, { method: 'PUT', body: adjustment },
  ),
  adjustInventory: (token: string | null, item: InventoryItem, stock: number, reason: string) => request<{ item: InventoryItem }>(
    `${base}/inventory`, token, { method: 'PUT', body: { storeId: item.storeId, productId: item.productId, variantId: item.variantId, stock, expectedRevision: item.revision, reason } },
  ),
  quote: (token: string | null, orderId: string, body: unknown) => request<DeliveryQuote>(`${orderPath(orderId)}/quote`, token, { body }),
  confirm: (token: string | null, orderId: string, body: unknown) => request<AdminOrder>(`${orderPath(orderId)}/confirm`, token, { body }),
  demoDispatch: (token: string | null, orderId: string) => request<{ order: AdminOrder }>(`${orderPath(orderId)}/demo-dispatch`, token, { body: {} }),
  startPreparation: (token: string | null, orderId: string, shipmentId?: string) => request<AdminOrder>(`${orderPath(orderId)}/start-preparation`, token, { body: { shipmentId } }),
  readyForDispatch: (token: string | null, orderId: string, shipmentId?: string, packageConfirmed?: boolean) => request<AdminOrder>(`${orderPath(orderId)}/ready-for-dispatch`, token, { body: { shipmentId, packageConfirmed } }),
  simulateInventoryDelivery: (token: string | null, orderId: string) => request<AdminOrder>(
    `${orderPath(orderId)}/simulate-inventory-delivery`, token, { body: {} },
  ),
};
