import { firstPartyOptions, firstPartySessions } from './browserSessionPolicy';
import { exchangeLegacyOrder, firstPartyGuestOrders, legacyGuestTokens, saveLegacyOrderAccess } from './guestSessionClient';
import { prepareCheckout, finishCheckout, CheckoutAttemptNeedsReview } from './checkoutAttemptClient';
import { subscribeOrderChanges } from './orderUpdatesClient';
import { AdminRequestError, adminSetupState, type AdminSetupState } from './adminAccessStatus';
import type {AddressSearchResult} from './addressSearch';
import { backendAuthorization, backendFetch, backendUrl, isBoltSplitDeployment, splitCustomerAccountNotice } from './backendRequest';
import { Product, Store, Order, GPSTelemetry, DriverProfile, GPSTrackingPoint } from '../types';
import type { CustomerTracking } from '../types/customerTracking';
import { INITIAL_PRODUCTS, INITIAL_STORES, INITIAL_ORDERS, INITIAL_DRIVERS } from '../data/seedData';
import { DeliveryQuote, QuoteRequest, evaluateDeliveryQuote } from './deliveryService';

const reverseLookupMessages = {
  'no-results':'No encontramos una dirección para este punto. Puedes mover el pin o escribir la dirección.',
  'rate-limit':'Se alcanzó el límite de consultas. Espera un momento antes de reintentar.',
  'invalid':'El punto no tiene coordenadas válidas. Vuelve a marcarlo en el mapa.',
  'unavailable':'El servicio de direcciones no está disponible en este momento.',
  'network':'No pudimos conectar con el servicio de direcciones. Revisa tu conexión.',
};

export class ReverseGeocodeError extends Error {
  constructor(public readonly kind: keyof typeof reverseLookupMessages) { super(reverseLookupMessages[kind]); }
}

const BASE_URL = '/api/v1';
let pageAdminToken: string | undefined;

// Reused administrative tools share the verified live session for this page.
export function bindPageAdminToken(token: string) {
  pageAdminToken = token;
  return () => { if (pageAdminToken === token) pageAdminToken = undefined; };
}


function authorizedFetch(url: string | URL, init: RequestInit = {}, guestOnly = false) {
  const target = backendUrl(url);
  const headers = new Headers(init.headers);
  if (firstPartySessions()) {
    if (!guestOnly && /^\/api\/v1\/orders(?:\/|$)/.test(target.pathname)) headers.set('X-Bolt-Actor', 'staff');
    return backendFetch(url, { ...init, headers });
  }
  if (!guestOnly && !headers.has('Authorization')) {
    backendAuthorization(target, api.getStoredAdminToken(), target.origin)
      .forEach((value, name) => headers.set(name, value));
  }
  const orderPath = /^\/api\/v1\/orders\/([^/]+)(?:\/|$)/.exec(target.pathname);
  if (orderPath) {
    const token = legacyGuestTokens()[decodeURIComponent(orderPath[1])];
    if (token) headers.set('X-Order-Token', token);
  }
  return backendFetch(url, { ...init, headers });
}

export const api = {
  saveOrderAccess: saveLegacyOrderAccess,
  subscribeOrderChanges(orderId: string, onChange: () => void) {
    return subscribeOrderChanges(signal => authorizedFetch(`${BASE_URL}/orders/${encodeURIComponent(orderId)}/events`, {
      headers: { Accept: 'text/event-stream' }, cache: 'no-store', redirect: 'error', signal,
    }, true), onChange);
  },
  hasOrderAccess: (orderId: string) => !firstPartySessions() && !!legacyGuestTokens()[orderId],
  async uploadEntrancePhoto(orderId:string,photoId:string,blob:Blob,destinationKey:string) {
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
    try {
      const res=await authorizedFetch(`${BASE_URL}/orders/${encodeURIComponent(orderId)}/entrance-photo`,{method:'PUT',cache:'no-store',signal:controller.signal,headers:{'Content-Type':'image/jpeg','X-Photo-Id':photoId,'X-Photo-Destination':encodeURIComponent(destinationKey)},body:blob},true);
      if(!res.ok){const data=await res.json().catch(()=>({}));throw new Error(data.error || 'La foto quedó pendiente. Puedes reintentar desde el seguimiento.');}
    }catch(error){if(controller.signal.aborted)throw Error('El envío de la foto tardó demasiado. Tu pedido sigue confirmado; puedes reintentar la foto.');throw error;}
    finally{clearTimeout(timer)}
  },
  async getEntrancePhoto(orderId:string,audience:'customer'|'admin'|'driver',dispatchId?:string,driverToken?:string):Promise<Blob|null> {
    const res=audience==='driver'
      ?await backendFetch(`${BASE_URL}/driver/dispatches/${encodeURIComponent(dispatchId||'')}/entrance-photo`,{cache:'no-store',headers:{Authorization:`Bearer ${driverToken||''}`}})
      :await authorizedFetch(`${BASE_URL}/orders/${encodeURIComponent(orderId)}/entrance-photo`,{cache:'no-store'},audience==='customer');
    if(res.status===404)return null;if(!res.ok)throw Error('No pudimos cargar la foto.');return res.blob();
  },
  async transportAdmin(path:string, method='GET', body?:unknown) {
    const res=await authorizedFetch(`${BASE_URL}/admin/${path}`,{method,headers:{'Content-Type':'application/json',Authorization:`Bearer ${api.getStoredAdminToken() || ''}`},body:body===undefined?undefined:JSON.stringify(body)});
    const data=await res.json();if(!res.ok)throw new Error(data.error || 'No se pudo guardar transporte');return data;
  },
  async getDeliveryQuote(req: QuoteRequest, localStores?: Store[], localProducts?: Product[]): Promise<DeliveryQuote> {
    const res = await authorizedFetch(`${BASE_URL}/delivery/quote`, {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(req), cache:'no-store'
    });
    if(!res.ok) throw new Error('No se pudo validar la entrega. Intenta nuevamente.');
    return res.json();
  },
  getAddressCoverage({address, details, coordinates, municipality, locality, neighborhood}: QuoteRequest['destination']): Promise<DeliveryQuote> {
    return api.getDeliveryQuote({
      destination: {address, details, coordinates, municipality, locality, neighborhood},
      items: [],
      requestedMode: 'TURBO',
    });
  },

  async reverseGeocode(lat: number, lng: number): Promise<{address:string; formattedAddress?:string; municipality?:string; locality?:string; neighborhood?:string; source?:'BOGOTA_CADASTRE'; approximate?:boolean}> {
    const query = new URLSearchParams({lat:String(lat), lng:String(lng)});
    let res: Response;
    try {
      res = await backendFetch(`${BASE_URL}/geocode/reverse?${query}`, {cache:'no-store'});
    } catch {
      throw new ReverseGeocodeError('network');
    }
    if (res.status === 429) throw new ReverseGeocodeError('rate-limit');
    if (res.status === 400) throw new ReverseGeocodeError('invalid');
    const data = await res.json().catch(() => null);
    if (res.status === 404 && data?.status === 'ZERO_RESULTS') throw new ReverseGeocodeError('no-results');
    if (!res.ok || typeof data?.address !== 'string' || !data.address.trim()) throw new ReverseGeocodeError('unavailable');
    return data;
  },

  async forwardGeocode(address: string, municipality: string): Promise<AddressSearchResult> {
    try {
      const query=new URLSearchParams({address,municipality});
      const res = await authorizedFetch(`${BASE_URL}/geocode/forward?${query}`,{cache:'no-store'});
      if (!res.ok) throw Error('Address lookup unavailable');
      const result=await res.json();
      if(!Array.isArray(result?.candidates)) throw Error('Address search response changed; retry after reload');
      return result;
    } catch {
      return {status:'UNAVAILABLE',candidates:[],message:'No pudimos consultar el mapa. Conservamos tu dirección; intenta de nuevo.'};
    }
  },

  async getStores(): Promise<Store[]> {
    try {
      const res = await authorizedFetch(`${BASE_URL}/stores`);
      if (!res.ok) throw new Error('Error al consultar sedes');
      return await res.json();
    } catch {
      return isBoltSplitDeployment() ? [] : INITIAL_STORES.filter(store => store.isActive);
    }
  },

  async getCatalog(params?: { category?: string; species?: string; q?: string; storeId?: string }, options?: { requireServer?: boolean; signal?: AbortSignal }): Promise<Product[]> {
    try {
      const url = backendUrl(`${BASE_URL}/catalog`);
      if (params?.category) url.searchParams.append('category', params.category);
      if (params?.species) url.searchParams.append('species', params.species);
      if (params?.q) url.searchParams.append('q', params.q);
      if (params?.storeId) url.searchParams.append('storeId', params.storeId);

      const res = await authorizedFetch(url.toString(), { signal: options?.signal });
      if (!res.ok) throw new Error('Error al cargar catálogo');
      const catalog = await res.json();
      if (!Array.isArray(catalog)) throw new Error('Catálogo inválido');
      return catalog;
    } catch (error) {
      if (options?.requireServer || isBoltSplitDeployment()) throw error;
      return INITIAL_PRODUCTS;
    }
  },

  async createOrder(payload: any, demoScope?: 'cash-review'): Promise<Order> {
    const fingerprint=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(payload))))).map(b=>b.toString(16).padStart(2,'0')).join('');
    const isCashReview = demoScope === 'cash-review';
    let legacyDemoRequestId: string | undefined;
    if (isCashReview) {
      try {
        const prior = JSON.parse(sessionStorage.getItem('bolt_demo_cash_review_request') || 'null');
        if (prior?.fingerprint === fingerprint && typeof prior.requestId === 'string') legacyDemoRequestId = prior.requestId;
      } catch { /* Session storage may be unavailable. */ }
    }
    const attempt = await prepareCheckout(isCashReview ? 'demo-cash:' + fingerprint : fingerprint, legacyDemoRequestId);
    const res = await authorizedFetch(`${BASE_URL}/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...attempt },
      body: JSON.stringify(payload),
    }, true);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      if (err.code === 'CHECKOUT_REVIEW_REQUIRED') throw new CheckoutAttemptNeedsReview(attempt['Idempotency-Key']);
      const failure = new Error(err.error || 'No se pudo crear el pedido');
      if (err.code === 'CARGO_SHIPMENT_UNAVAILABLE' && ['phone','name','email'].includes(err.field)) {
        throw Object.assign(failure, {contactField: err.field});
      }
      throw failure;
    }
    const created:Order=await res.json();
    if(created.guestAccessToken)saveLegacyOrderAccess(created.id,created.guestAccessToken);
    finishCheckout(attempt['Idempotency-Key']);
    if (legacyDemoRequestId) {
      try { sessionStorage.removeItem('bolt_demo_cash_review_request'); } catch { /* The order was confirmed. */ }
    }
    return created;
  },

  async getOrder(orderId: string, guestOnly=false, signal?: AbortSignal): Promise<Order> {
    if (guestOnly && firstPartySessions() && legacyGuestTokens()[orderId]) {
      await exchangeLegacyOrder(orderId).catch(() => {});
    }
    const res = await authorizedFetch(`${BASE_URL}/orders/${encodeURIComponent(orderId)}`,{cache:'no-store', signal},guestOnly);
    if (!res.ok) throw Object.assign(new Error('Pedido no encontrado'), {status:res.status});
    const order: Order = await res.json();
    if (order?.id !== orderId) throw new Error('La respuesta no corresponde a este pedido.');
    return order;
  },

  async getDeliveryPushKey(orderId: string, signal: AbortSignal) {
    const res = await authorizedFetch(`${BASE_URL}/orders/${encodeURIComponent(orderId)}/delivery-push`,
      { cache: 'no-store', signal }, true);
    if (!res.ok || !res.headers.get('Content-Type')?.includes('application/json')) return;
    const data = await res.json();
    return typeof data.publicKey === 'string' ? data.publicKey : undefined;
  },

  async updateDeliveryPush(orderId: string, method: 'POST' | 'DELETE', subscription: PushSubscriptionJSON) {
    const res = await authorizedFetch(`${BASE_URL}/orders/${encodeURIComponent(orderId)}/delivery-push`, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(subscription),
    }, true);
    if (!res.ok) throw new Error(method === 'POST' ? 'No se pudieron activar los avisos.' : 'No se pudieron desactivar los avisos.');
  },

  async getGuestOrders():Promise<Order[]> {
    if (firstPartySessions()) return firstPartyGuestOrders();
    const results=await Promise.allSettled(Object.keys(legacyGuestTokens()).map(id=>api.getOrder(id,true)));
    return results.filter((r):r is PromiseFulfilledResult<Order>=>r.status==='fulfilled').map(r=>r.value);
  },
  async getCustomerOrders(authenticated:boolean):Promise<Order[]> {
    if(!authenticated)return api.getGuestOrders();
    if (isBoltSplitDeployment()) throw Error(splitCustomerAccountNotice);
    const response=await fetch('/api/customer/orders',{credentials:'same-origin',cache:'no-store'});
    if(!response.ok)throw Error('No se pudieron consultar tus pedidos');return response.json();
  },
  async linkGuestOrder(id:string, accountId:string) {
    if (isBoltSplitDeployment()) throw Error(splitCustomerAccountNotice);
    const token=firstPartySessions() ? undefined : legacyGuestTokens()[id];if(!firstPartySessions() && !token)throw Error('Recupera primero el acceso privado a esta compra.');
    if(!accountId)throw Error('Inicia sesión antes de vincular la compra.');
    const path = `/api/customer/orders/${encodeURIComponent(id)}/link`;
    const options: RequestInit = { method: 'POST', credentials: 'same-origin', headers: {
      'Content-Type': 'application/json', 'X-Customer-Id': accountId, ...(token && { 'X-Order-Token': token }),
    }, body: '{}' };
    const response = await fetch(path, firstPartySessions() ? firstPartyOptions(path, options) : options);
    const data=await response.json();if(!response.ok)throw Error(data.error||'No se pudo vincular la compra');
  },

  async getOrders(params?: { storeId?: string; status?: string }): Promise<Order[]> {
    if(!firstPartySessions() && !api.getStoredAdminToken()){const results=await Promise.allSettled(Object.keys(legacyGuestTokens()).map(id=>api.getOrder(id)));return results.filter((r):r is PromiseFulfilledResult<Order>=>r.status==='fulfilled').map(r=>r.value).filter(o=>(!params?.storeId||o.storeId===params.storeId)&&(!params?.status||o.fulfillmentStatus===params.status));}
    try {
      const url = backendUrl(`${BASE_URL}/orders`);
      if (params?.storeId) url.searchParams.append('storeId', params.storeId);
      if (params?.status) url.searchParams.append('status', params.status);
      const res = await authorizedFetch(url.toString());
      if (!res.ok) throw new Error('Error al cargar pedidos');
      return await res.json();
    } catch {
      return [];
    }
  },

  async uploadPrescription(orderId: string, data: { documentUrl: string; documentName: string; vetName?: string; vetLicense?: string }): Promise<any> {
    const res = await authorizedFetch(`${BASE_URL}/orders/${orderId}/prescription`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    }, true);
    if (!res.ok) throw new Error('Error al subir fórmula veterinaria');
    return await res.json();
  },

  async getTracking(orderId: string, shipmentId?: string, guestOnly=false, simulationStartedAt?: number, signal?: AbortSignal): Promise<CustomerTracking> {
    const orderPath = `${BASE_URL}/orders/${encodeURIComponent(orderId)}/tracking`;
    const params = new URLSearchParams();
    if (shipmentId) params.set('shipmentId', shipmentId);
    if (simulationStartedAt !== undefined) params.set('simulationStartedAt', String(simulationStartedAt));
    const url = params.size > 0 ? `${orderPath}?${params}` : orderPath;
    const res = await authorizedFetch(url,{cache:'no-store', signal},guestOnly);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw Object.assign(new Error(err.error || 'Error al consultar rastreo'), {status:res.status});
    }
    const tracking: CustomerTracking = await res.json();
    if (tracking?.orderId !== orderId || tracking.shipmentId !== shipmentId)
      throw new Error('El seguimiento no corresponde a esta entrega.');
    return tracking;
  },

  async getTelemetryHistory(orderId: string, shipmentId?: string): Promise<{ orderId: string; shipmentId?: string; history: GPSTrackingPoint[]; count: number }> {
    const url = shipmentId
      ? `${BASE_URL}/orders/${orderId}/telemetry/history?shipmentId=${encodeURIComponent(shipmentId)}`
      : `${BASE_URL}/orders/${orderId}/telemetry/history`;
    const res = await authorizedFetch(url);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Error al consultar historial de telemetría');
    }
    return await res.json();
  },

  async verifyDelivery(orderId: string, deliveryCode: string, shipmentId?: string): Promise<any> {
    const res = await authorizedFetch(`${BASE_URL}/orders/${orderId}/verify-delivery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deliveryCode, shipmentId }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Código incorrecto');
    }
    return await res.json();
  },

  async sendGpsTelemetry(telemetry: GPSTelemetry | GPSTrackingPoint, driverId?: string): Promise<{ status: string; point: any; count: number }> {
    const res = await authorizedFetch(`${BASE_URL}/driver/gps`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-actor-role': 'CONDUCTOR',
        ...(driverId ? { 'x-driver-id': driverId } : {}),
      },
      body: JSON.stringify(telemetry),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Error enviando telemetría GPS (${res.status})`);
    }
    return await res.json();
  },

  async updateOrderStatus(
    orderId: string,
    status: string,
    shipmentId?: string,
    reason?: string,
    deliveryCode?: string,
    role?: string
  ): Promise<any> {
    const res = await authorizedFetch(`${BASE_URL}/operations/orders/${orderId}/status`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(role ? { 'x-actor-role': role } : {}),
      },
      body: JSON.stringify({ status, shipmentId, reason, deliveryCode }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Error al actualizar estado');
    }
    return await res.json();
  },

  async getOrderHistory(orderId: string): Promise<any> {
    const res = await authorizedFetch(`${BASE_URL}/orders/${orderId}/history`);
    if (!res.ok) throw new Error('Error al consultar historial del pedido');
    return await res.json();
  },

  async cancelOrder(orderId: string, reason?: string, role: string = 'CLIENTE', shipmentId?: string, guestOnly=false): Promise<any> {
    const res = await authorizedFetch(`${BASE_URL}/orders/${orderId}/cancel`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-actor-role': role,
      },
      body: JSON.stringify({ reason, role, shipmentId }),
    },guestOnly);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'No se pudo cancelar el pedido');
    }
    return await res.json();
  },

  async confirmPhysicalReturn(orderId: string, inspectorName: string, notes?: string, shipmentId?: string): Promise<any> {
    const res = await authorizedFetch(`${BASE_URL}/operations/orders/${orderId}/confirm-physical-return`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inspectorName, notes, shipmentId }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Error al confirmar devolución física');
    }
    return await res.json();
  },

  async reviewPrescription(orderId: string, status: 'APROBADA' | 'RECHAZADA', reviewNotes: string, reviewerName?: string): Promise<any> {
    const res = await authorizedFetch(`${BASE_URL}/operations/orders/${orderId}/prescription/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status, reviewNotes, reviewerName }),
    });
    return await res.json();
  },

  async assignDriver(orderId: string, driverId: string, shipmentId?: string): Promise<any> {
    const res = await authorizedFetch(`${BASE_URL}/operations/orders/${orderId}/assign-driver`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ driverId, shipmentId }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Error al asignar conductor');
    }
    return await res.json();
  },

  async getIntegrationsStatus(): Promise<any> {
    const res = await authorizedFetch(`${BASE_URL}/integrations/status`, { cache: 'no-store' }).catch(() => null);
    if (!res?.ok) return null;
    return await res.json().catch(() => null);
  },

  async verifyStoreEntrance(storeId: string, coordinates: { lat: number; lng: number }, verifiedBy?: string): Promise<any> {
    const res = await authorizedFetch(`${BASE_URL}/stores/${storeId}/verify-entrance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ coordinates, verifiedBy }),
    });
    if (!res.ok) throw new Error('Error al guardar verificación de entrada de bodega');
    return await res.json();
  },

  async getShopifyStatus(): Promise<any> {
    const res = await authorizedFetch(`${BASE_URL}/shopify/status`, { cache: 'no-store' });
    if (!res.ok) throw new Error('No se pudo consultar el estado de Shopify con esta sesión.');
    return res.json();
  },

  async syncShopifyInventory(): Promise<any> {
    try {
      const res = await authorizedFetch(`${BASE_URL}/shopify/sync`, { method: 'POST' });
      if (!res.ok) throw new Error('Error al sincronizar inventario con Shopify');
      return await res.json();
    } catch {
      const { shopifyService } = await import('./shopifyService');
      const state = await shopifyService.triggerReconciliation();
      return { message: 'Sincronización simulada exitosa', state };
    }
  },

  async simulateShopifyWebhook(storeId: string, sku: string, newOnHand: number, committed: number = 0): Promise<any> {
    const res = await authorizedFetch(`${BASE_URL}/shopify/simulate-webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ storeId, sku, newOnHand, committed }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Error al simular webhook de Shopify');
    }
    return await res.json();
  },

  // ==========================================
  // AUTENTICACIÓN Y SEGURIDAD ADMINISTRATIVA
  // ==========================================

  getStoredAdminToken(): string | null {
    if (firstPartySessions()) return null;
    if (pageAdminToken !== undefined) return pageAdminToken;
    try{return localStorage.getItem('bolt_admin_token') || sessionStorage.getItem('bolt_admin_token');}catch{return null;}
  },

  setStoredAdminToken(token: string | null): void {
    if (firstPartySessions()) return;
    if (token) {
      localStorage.setItem('bolt_admin_token', token);
      sessionStorage.setItem('bolt_admin_token', token);
    } else {
      localStorage.removeItem('bolt_admin_token');
      sessionStorage.removeItem('bolt_admin_token');
    }
  },

  async getAuthStatus(signal?: AbortSignal): Promise<{ setupState: AdminSetupState; isSetupRequired: boolean; isAuthenticated: boolean; user?: any }> {
    const token = this.getStoredAdminToken();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await authorizedFetch(`${BASE_URL}/auth/status`, { headers, signal });
    const data = await res.json();
    if (!res.ok) throw new AdminRequestError('No pudimos comprobar el acceso administrativo.', res.status, data?.code);
    return { ...data, setupState: adminSetupState(data) };
  },

  async setupMasterAdmin(payload: { email: string; password: string; name: string }, setupToken: string): Promise<any> {
    const res = await authorizedFetch(`${BASE_URL}/auth/setup-admin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bolt-Admin-Setup-Token': setupToken },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new AdminRequestError(data.error || 'Error al configurar administrador', res.status, data.code);
    if (data.token) {
      this.setStoredAdminToken(data.token);
    }
    return data;
  },

  async loginAdmin(email: string, password: string): Promise<any> {
    const res = await authorizedFetch(`${BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json();
    if (!res.ok) throw new AdminRequestError(data.error || 'Credenciales inválidas', res.status, data.code);
    if (data.token) {
      this.setStoredAdminToken(data.token);
    }
    return data;
  },

  async getAdminMe(): Promise<any> {
    const token = this.getStoredAdminToken();
    if (!firstPartySessions() && !token) return null;
    const res = await authorizedFetch(`${BASE_URL}/auth/me`, {
      headers: { 'Authorization': `Bearer ${token}` },
    });
    if (!res.ok) {
      if (pageAdminToken === undefined) this.setStoredAdminToken(null);
      return null;
    }
    return await res.json();
  },

  async logoutAdmin(): Promise<void> {
    const token = this.getStoredAdminToken();
    if (firstPartySessions() || token) {
      const result = await authorizedFetch(`${BASE_URL}/auth/logout`, {
        method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!result.ok && result.status !== 401) throw Error('No se pudo cerrar la sesión. Vuelve a intentarlo.');
    }
    this.setStoredAdminToken(null);
  },

  // ==========================================
  // GESTIÓN DE CATÁLOGO ADMINISTRATIVO (CRUD)
  // ==========================================

  async getAdminCatalog(params?: { q?: string; category?: string; status?: string }): Promise<Product[]> {
    const token = this.getStoredAdminToken();
    const url = backendUrl(`${BASE_URL}/admin/catalog`);
    if (params?.q) url.searchParams.append('q', params.q);
    if (params?.category) url.searchParams.append('category', params.category);
    if (params?.status) url.searchParams.append('status', params.status);

    const headers: Record<string, string> = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await authorizedFetch(url.toString(), { headers });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Error al consultar catálogo administrativo');
    }
    return await res.json();
  },

  async createAdminProduct(productData: Partial<Product>): Promise<Product> {
    const token = this.getStoredAdminToken();
    const res = await authorizedFetch(`${BASE_URL}/admin/catalog/products`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify(productData),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Error al crear producto');
    return data.product;
  },

  async updateAdminProduct(id: string, updates: Partial<Product>): Promise<Product> {
    const token = this.getStoredAdminToken();
    const res = await authorizedFetch(`${BASE_URL}/admin/catalog/products/${id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify(updates),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Error al actualizar producto');
    return data.product;
  },

  async toggleProductStatus(id: string): Promise<{ product: Product; newStatus: string }> {
    const token = this.getStoredAdminToken();
    const res = await authorizedFetch(`${BASE_URL}/admin/catalog/products/${id}/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Error al cambiar estado del producto');
    return data;
  },

  async updateVariantPriceStock(id: string, payload: { expectedRevision?: string; variantId?: string; priceCOP?: number; stockByStore?: Record<string, number>; presentationName?: string }): Promise<Product> {
    const token = this.getStoredAdminToken();
    const res = await authorizedFetch(`${BASE_URL}/admin/catalog/products/${id}/pricing-stock`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Error al actualizar precio o inventario');
    return data.product;
  },

  async applyCatalogImages(patches: import('./catalogImagePatch').CatalogImagePatch[]): Promise<{changed:number}> {
    const res=await authorizedFetch(`${BASE_URL}/admin/catalog/images/apply`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({patches})});
    const data=await res.json();if(!res.ok)throw new Error(data.error||'No se pudo guardar la fotografía');return data;
  },

  async uploadCatalogImage(dataUrl: string, filename?: string): Promise<{ url: string; filename: string; size: number }> {
    const token = this.getStoredAdminToken();
    const res = await authorizedFetch(`${BASE_URL}/admin/catalog/upload-image`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify({ dataUrl, filename }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Error al subir imagen');
    return data;
  },

  async getCatalogAuditLog(productId?: string): Promise<any[]> {
    const token = this.getStoredAdminToken();
    const url = backendUrl(`${BASE_URL}/admin/catalog/audit`);
    if (productId) url.searchParams.append('productId', productId);

    const headers: Record<string, string> = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await authorizedFetch(url.toString(), { headers });
    if (!res.ok) throw new Error('Error al consultar historial de auditoría');
    return await res.json();
  },
};
