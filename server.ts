import { customerOrderDetail, customerOrderHistory, staffOrderDetail, staffShipment, staffHistory, staffTelemetry } from './src/lib/orderViews';
import { OrderUpdates } from './src/lib/orderUpdates';
import { AsyncLocalStorage } from 'node:async_hooks';
import { authorizeGuestOrder, guestSessionId, checkoutVerifier, checkoutProofRequired, mountCheckoutAttempt, sameCheckoutAttempt } from './src/lib/checkoutAttempt';
import {DELIVERY_DATA_UNAVAILABLE} from './src/lib/checkoutReadiness';
import {pendingDeliveryOrder} from './src/lib/pendingDeliveryOrder';
import { acceptsDemoOrigin } from './src/lib/demoOrigin';
import { pilotScope } from './src/lib/pilotScope';
import { configureRappiCargo } from './src/lib/rappiCargoConfig';
import { hasKennedyCheckout, kennedyCabanosProduct, kennedyCabanosSku, kennedyCheckoutConfig, kennedyStoreId, mountKennedyCheckout } from './src/lib/kennedyCheckout';
import { mountRappiCargoWebhook } from './src/lib/rappiCargoWebhook';
import { deliveryPushConfig, DeliveryWebPush, mountDeliveryWebPush, sendDeliveryPush } from './src/lib/deliveryWebPush';
import { providerShipment } from './src/lib/dispatchProviders';
import { adminEntry, adminEntryPath } from './deployment/admin-entry.mjs';
import { mountCustomerAccounts } from './src/customer/routes';
import {searchDeliveryAddress} from './src/lib/forwardGeocoding';
import {findBogotaCadastreAddress} from './src/lib/bogotaCadastre';
import {consultGeocoding, type GeocodingOutcome} from './src/lib/geocodingProvider';
import {mountEntrancePhotos} from './src/lib/entrancePhotoRoutes';
import {mountProductPhotoSearch} from './src/lib/productPhotoSearchRoutes';
import type {ProductPhotoRecognizer} from './src/lib/productPhotoSearch';
import {mountTrackingRecovery} from './src/lib/trackingRecovery';
import {simulationEnabled,LocalSimulationProvider,mountDispatchSimulation} from './src/lib/dispatchSimulation';
import {DispatchService, DispatchError} from './src/lib/dispatchService';
import { dispatchBlocksCancellation } from './src/lib/orderCancellation';
import {mountDispatchRoutes,mountOrderAccess} from './src/lib/dispatchRoutes';
import { dispatchStageWebhookConfig, startDispatchStageWebhook } from './src/lib/dispatchStageWebhook';
import { COVERAGE_MUNICIPALITIES, scheduledServiceReady } from './src/data/coverageConfig';
import { TransportRepository } from './src/lib/transportRepository';
import { validateTransportAttributes } from './src/lib/transportPlanner';
import { CatalogOperations } from './src/lib/catalogOperations';
import { boltAdminOrder, boltAdminPhotoPath, mountBoltAdmin } from './src/lib/boltAdminRoutes';
import { activateBoltAdminDemoProduct, BOLT_ADMIN_DEMO_PRODUCT_ID, BOLT_ADMIN_DEMO_STORE_ID, boltCustomerDemoCheckout, boltCustomerDemoVehicle, isBoltCustomerDemoDriver, isBoltCustomerDemoOrder, boltAdminDemoProduct, boltAdminDemoReviewContext, boltGalleryDemoProduct, createBoltAdminDemoOrder, isBoltAdminDemoOrder } from './src/lib/boltAdminDemo';
import { cashDemoDriverId, cashDemoSku, cashDemoVehicle, isDemoCashCheckoutOrder } from './src/lib/demoCashCheckout';
import { isApprovedDemoTracking, projectApprovedDemoTracking } from './src/lib/demoTrackingApproval';
import { CASH_REVIEW_SKU, cashReviewBasket, cashReviewContext, cashReviewProduct, cashReviewStores, isCashReviewOrder } from './src/lib/demoCashReview';
import { createCustomerDemoDispatch } from './src/lib/boltCustomerDemoDispatch';
import { matchesCatalogCategory } from './src/lib/catalogCategories';
import { withoutRedundantCatalogCards } from './src/lib/catalogDuplicates';
import { acquireCatalogWriterLock } from './src/lib/catalogWriterLock';
import { describeWarehouse } from './src/lib/warehouseAssignment';
import { enrichDestination } from './src/lib/serverGeography';
import { parseAddressComponents } from './src/lib/addressGeography';
import { buildCustomerTracking, CUSTOMER_TRACKING_TRAIL_POINTS } from './src/lib/customerTracking';
// Set DISABLE_HMR per AI Studio environment constraints
if (process.env.DISABLE_HMR === undefined) {
  process.env.DISABLE_HMR = 'true';
}

import express, { Request, Response, type NextFunction } from 'express';
import { mountApiRateLimit } from './src/lib/apiRateLimit';
import { publicCatalogHeaders, privateResponse, revalidate, staticCacheHeaders } from './src/lib/httpCache';
import { startupProblemCode } from './src/lib/startupDiagnostics';
import { mountProductionHttp } from './src/lib/productionHttp';
import { createServiceMonitoring } from './src/lib/serviceMonitoring';
import { mountAvailabilityDrill } from './src/lib/availabilityDrillRoutes';
import { operationalMetrics } from './src/lib/operationalMetrics';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { INITIAL_PRODUCTS, INITIAL_STORES } from './src/data/seedData';
import { Order, Product, Store, DriverProfile, GPSTelemetry, OrderActor, ActorRole } from './src/types';
import { evaluateDeliveryQuote, DELIVERY_CONFIG, validateScheduledBooking, generateScheduledSlots, warehouseStockShortage } from './src/lib/deliveryService';
import { shopifyService } from './src/lib/shopifyService';
import { loadPrivateInventorySnapshot, PrivateInventoryResult } from './src/lib/privateInventoryLoader';
import { localCatalogService } from './src/lib/localCatalogService';
import { providerRouteLimit } from './src/lib/providerQuota';
import { mountWompiLookup } from './src/lib/wompiLookup';
import { ordersRepository } from './src/lib/ordersRepository';
import { AdminAuthService } from './src/lib/adminAuthService';
import { createDemoCoordinationEmail } from './src/lib/demoCoordinationEmail';
import { authorizeRecentMfa, mountStaffMfa, sendStaffMfaError, staffToken } from './src/lib/staffMfaRoutes';
import { clearSessionCookie, firstPartySessionsEnabled, selectedStaffOrder, staffSessionResponse } from './src/lib/firstPartySession';
import { catalogRepository } from './src/lib/catalogRepository';
import {
  resolveTerritorialAssignment,
  canonicalizeBogotaLocality,
  isSoachaMunicipality,
  TerritorialAssignmentResult,
} from './src/lib/territoryConfig';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Identity is derived exclusively from verified server sessions or an order capability.
function extractActor(req:Request, _defaultRole?:ActorRole):OrderActor {
  const session=(req as any).adminSession;
  return session?{role:'ADMINISTRADOR',id:session.userId,name:session.name}:{role:'CLIENTE',id:(req as any).authorizedOrderId};
}

// Authoritative in-memory state initialized from local catalog repository (persisted overrides + 3.830 productos agrupados)
let stores: Store[] = localCatalogService.getStores().length > 0 ? localCatalogService.getStores() : JSON.parse(JSON.stringify(INITIAL_STORES));
const pilot = pilotScope(process.env);
const activeStores = () => stores.filter(store => store.isActive && (!pilot || pilot.storeIds.includes(store.id)));
const deliveryStores = () => pilot ? activeStores() : stores;
const initialProducts = catalogRepository.getAllProducts(true);

// Registro de carga de catálogo local
console.log(`[Catálogo Local] Iniciado con ${initialProducts.length} productos agrupados (${initialProducts.filter(p => p.status === 'ACTIVE').length} activos), ${localCatalogService.getTotalVariantsCount()} variantes y ${stores.length} bodegas.`);

// Comprobación de inventario privado (.bolt-private/shopify/snapshot.json no bloqueante)
const privateInventoryStatus: PrivateInventoryResult = loadPrivateInventorySnapshot();
console.log(`[Inventario Privado] ${privateInventoryStatus.message} Se utiliza el catálogo local estructurado.`);
let drivers: DriverProfile[] = ordersRepository.getAllDrivers();


const isDispatchSimulation=simulationEnabled();
const demoOrigin = process.env.BOLT_DEMO_PUBLIC_ORIGIN;
// Local simulations retain the ability to create fixtures for the historical review flow.
const allowLegacyDeliveryReview = isDispatchSimulation && (!demoOrigin || /^http:\/\/127\.0\.0\.1:\d+$/.test(demoOrigin));
if (isDispatchSimulation && (process.env.BOLT_ADMIN_INSTALLATION_ID || process.env.BOLT_ADMIN_CONTROL_DIR || process.env.BOLT_ADMIN_CLOSED_RECEIPT)) {
  throw Error('Usa una instalación administrativa independiente de la simulación.');
}
if (pilot && (isDispatchSimulation || activeStores().length !== pilot.storeIds.length)) {
  throw Error('La operación requiere una instalación separada y todas las sedes configuradas activas.');
}
const ownFleetOnly = !!pilot && process.env.BOLT_PILOT_OWN_FLEET_ONLY === '1';
const cargoOnly = !!pilot && process.env.BOLT_PILOT_CARGO_ONLY === '1';
if (ownFleetOnly && cargoOnly) throw Error('Selecciona un solo modo de despacho para el piloto.');
const pilotCheckoutHold = ownFleetOnly ? {
  code: 'PILOT_CHECKOUT_CLOSED',
  error: 'La sede aún no ha abierto la recepción de pedidos.',
} : {
  code: 'RAPPI_CASH_UNCONFIRMED',
  error: 'Estamos preparando el recaudo en efectivo para las entregas de BOLT. Aún no puedes confirmar tu pedido.',
};
if (isDispatchSimulation) {
  catalogRepository.registerBaselineProduct(boltAdminDemoProduct());
  catalogRepository.registerBaselineProduct(cashReviewProduct());
  const fixture = boltAdminDemoProduct();
  catalogRepository.registerBaselineProduct({
    ...fixture,
    id: cashDemoSku,
    sku: cashDemoSku,
    name: 'Alimento de prueba · Efectivo Suba',
    description: 'Referencia ficticia para probar el checkout en efectivo.',
    status: 'ACTIVE',
    presentaciones: undefined,
  });
}
const pawiseSample = isDispatchSimulation
  ? localCatalogService.getAllGroupedProducts().find(product => product.id === 'gid://shopify/Product/10416260317464')
  : undefined;
const demoGalleryProduct = pawiseSample ? boltGalleryDemoProduct(pawiseSample) : undefined;
if (demoGalleryProduct) catalogRepository.registerBaselineProduct(demoGalleryProduct);
const catalogOperations = new CatalogOperations({
  demo: isDispatchSimulation,
  file:path.join(process.cwd(),'.bolt-private','catalog-operations.json'),
  products:()=>catalogRepository.getAllProducts(true),
  stores:()=>stores,
  orders:()=>ordersRepository.getAllOrders(),
});
// Share a commercial snapshot only within the request that actually needs one.
const catalogRequest = new AsyncLocalStorage<{ products?: Product[] }>();
function currentSalesProducts(): Product[] {
  const request = catalogRequest.getStore();
  if (!request) return catalogOperations.getSalesProducts();
  return request.products ??= catalogOperations.getSalesProducts();
}
const transportRepository = new TransportRepository();
const simulationProvider=isDispatchSimulation?new LocalSimulationProvider(()=>transportRepository.read().config.vehicles[0]):undefined;
const kennedyCheckout = pilot?.storeIds.includes(kennedyStoreId) && !isDispatchSimulation ? kennedyCheckoutConfig(process.env) : undefined;
const rappiCargo = pilot && !ownFleetOnly && !isDispatchSimulation
  ? kennedyCheckout
    ? configureRappiCargo({ ...process.env, BOLT_PILOT_CARGO_ONLY: '1', BOLT_RAPPI_CARGO_SETTINGS: JSON.stringify(kennedyCheckout.cargoSettings) }, [kennedyStoreId])
    : configureRappiCargo(process.env, pilot.storeIds)
  : undefined;
const cabanosDraft = rappiCargo && kennedyCabanosProduct(kennedyCheckout);
if (cabanosDraft && !catalogRepository.getProductById(kennedyCabanosSku)) {
  const result = catalogRepository.createProduct(cabanosDraft, { email: '', name: 'Prueba interna Kennedy' });
  if (!result.success) throw Error('No se pudo registrar la referencia interna de Kennedy.');
}
const kennedyCabanos = cabanosDraft && catalogRepository.getProductById(kennedyCabanosSku);
const webPushConfig = rappiCargo && deliveryPushConfig(process.env);
const pilotCheckoutHeld = !!pilot && (process.env.BOLT_PILOT_CHECKOUT_ENABLED !== '1' || (!ownFleetOnly && !rappiCargo));
const dispatchService = new DispatchService({
  repo: ordersRepository,
  stores: deliveryStores,
  products: currentSalesProducts,
  transport: () => transportRepository.read().config,
  simulation: isDispatchSimulation,
  providers: simulationProvider ? [simulationProvider] : rappiCargo ? [rappiCargo.provider] : [],
  externalBudgetCOP: rappiCargo?.externalBudgetCOP,
  ownFleetOnly,
  cargoOnly,
  ...(kennedyCheckout && { allowLiveProviderBooking: (order: Order) =>
    order.storeId === kennedyStoreId && order.kennedyCheckoutInvite === kennedyCheckout.inviteHash }),
  cargoPushTracking: !!webPushConfig,
  holdDispatch: order => (isDispatchSimulation && isCashReviewOrder(order)) || (isBoltAdminDemoOrder(order) && !customerDemoDispatch?.isStarting(order.id)),
  simulationVehicle: order => isDemoCashCheckoutOrder(order) ? cashDemoVehicle : boltCustomerDemoVehicle(order),
  isSimulationDriver: id => id === cashDemoDriverId || isBoltCustomerDemoDriver(id),
});
const customerDemoDispatch = isDispatchSimulation
  ? createCustomerDemoDispatch(ordersRepository, dispatchService, () => stores)
  : undefined;
function transportContext(internalCheckout = false) {
  const config = transportRepository.read().config;
  const useCargo = cargoOnly || internalCheckout;
  return {
    config: { ...config, externalProviders: [] },
    drivers: useCargo ? [] : dispatchService.quoteDrivers(),
    orders: ordersRepository.getAllOrders(),
    cargoVehicles: useCargo ? rappiCargo?.vehicles ?? [] : undefined,
  };
}
function kennedyBasket(items: unknown, catalog: Product[]) {
  if (!kennedyCheckout || !Array.isArray(items) || items.length !== 1 || items[0]?.quantity !== 1) return false;
  return catalog.some(product => product.id === items[0].productId && product.sku === kennedyCheckout.sku);
}

function kennedyCatalog(catalog: Product[]) {
  if (!kennedyCheckout) return catalog;
  return catalog.map(product => product.sku === kennedyCheckout.sku ? {
    ...product, transport: kennedyCheckout.parcel,
    ...(cabanosDraft && product.id === kennedyCabanos?.id && {
      price: cabanosDraft.price,
      weightKg: cabanosDraft.weightKg,
      presentation: cabanosDraft.presentation,
      presentaciones: product.presentaciones?.map(variant => variant.sku === kennedyCabanosSku
        ? { ...variant, price: cabanosDraft.price, transport: kennedyCheckout.parcel }
        : variant),
      status: 'ACTIVE',
      rating: 0,
      reviewsCount: 0,
    }),
  } : product);
}

function quoteForPurchase(request: any, catalog=currentSalesProducts(), orderList=ordersRepository.getAllOrders(), reviewingOrder?:Order, internalCheckout = false) {
  request={...request,destination:enrichDestination(request.destination)};
  if (internalCheckout) catalog = kennedyCatalog(catalog);
  else catalog = catalog.filter(product => product.sku !== kennedyCabanosSku);
  const fixtureQuote=isBoltAdminDemoOrder(reviewingOrder);
  const cashBasket = isDispatchSimulation ? cashReviewBasket(request.items) : undefined;
  const capacityOrders=isDispatchSimulation ? orderList.filter(order=>
    cashBasket === 'review' ? isCashReviewOrder(order) : !isCashReviewOrder(order) && isBoltAdminDemoOrder(order)===fixtureQuote) : orderList;
  const context={...transportContext(internalCheckout),orders:capacityOrders};
  const scopedContext=cashBasket === 'review' ? cashReviewContext(activeStores(), context) :
    isDispatchSimulation ? boltAdminDemoReviewContext(reviewingOrder,context) : context;
  const quote=evaluateDeliveryQuote(request,deliveryStores(),catalog,capacityOrders,scopedContext);
  const checkoutHold = cashBasket === 'mixed'
    ? {code:'DEMO_BASKET_MIXED',error:'Prueba esta presentación en un carrito independiente.'}
    : internalCheckout
      ? quote.assignedStoreId !== kennedyStoreId || (request.items?.length && !kennedyBasket(request.items, catalog))
        ? { code: 'KENNEDY_PILOT_SCOPE', error: 'La prueba admite una unidad de la referencia acordada y una dirección atendida por Kennedy.' }
        : undefined
      : pilotCheckoutHeld ? pilotCheckoutHold : undefined;
  if (checkoutHold && quote.territoryInfo?.isCovered &&
      quote.eligibilityStatus !== 'OUT_OF_COVERAGE' && quote.eligibilityStatus !== 'ADDRESS_NEEDS_CONFIRMATION') {
    return {
      ...quote,
      eligibilityStatus: 'ESTIMATE_UNAVAILABLE' as const,
      reasonCode: checkoutHold.code,
      message: checkoutHold.error,
      basketValidated: false,
      recommendedMode: null,
      effectiveMode: undefined,
      availableModes: { turbo: false, turboDividido: false, scheduled: false },
      scheduledEligible: false,
      scheduledSlots: [],
      autoSwitchedToScheduled: false,
      transportPlan: undefined,
      confirmationToken: undefined,
      reviewRequestToken: undefined,
    };
  }
  if(quote.recommendedMode && quote.transportPlan?.feasible && quote.basketValidated) quote.confirmationToken=crypto.createHash('sha256').update(JSON.stringify({
    destination:{address:request.destination.address,coordinates:request.destination.coordinates,locality:request.destination.locality,municipality:request.destination.municipality},mode:quote.recommendedMode,slot:request.scheduledWindow ? {date:request.scheduledWindow.date,slotId:request.scheduledWindow.slotId}:null,
    charges:quote.charges,shipments:quote.transportPlan.shipments,items:(request.items||[]).map((i:any)=>[i.productId,i.quantity,catalog.find(p=>p.id===i.productId)?.price]).sort(),
  })).digest('hex');
  if (quote.reasonCode === 'TRANSPORT_DATA_PENDING') {
    quote.message = DELIVERY_DATA_UNAVAILABLE;
    if (allowLegacyDeliveryReview && quote.inventoryValidated && quote.assignedStoreId && quote.territoryInfo?.isCovered) {
      quote.reviewRequestToken = crypto.createHash('sha256').update(JSON.stringify({kind:'PENDING_REVIEW_ONLY',destination:{address:request.destination.address,coordinates:request.destination.coordinates,locality:request.destination.locality,municipality:request.destination.municipality},storeId:quote.assignedStoreId,mode:request.requestedMode,items:(request.items||[]).map((i:any)=>[i.productId,i.quantity,catalog.find(p=>p.id===i.productId)?.price]).sort()})).digest('hex');
    }
  }
  return quote;
}
export async function startServer(customerOverride?: Parameters<typeof mountCustomerAccounts>[2], photoRecognizer?: ProductPhotoRecognizer) {
  if(customerOverride && (!isDispatchSimulation || process.env.NODE_ENV==='production'))throw Error('Customer fixture is restricted to isolated local simulations');
  if(photoRecognizer && (!isDispatchSimulation || process.env.NODE_ENV==='production'))throw Error('Photo recognition fixture is restricted to isolated local simulations');
  acquireCatalogWriterLock();
  acquireCatalogWriterLock(process.env.BOLT_DATA_DIR || path.join(process.cwd(),'src/data'));
  dispatchService.guestAccess.activate(process.env.BOLT_FIRST_PARTY_SESSIONS === '1');
  dispatchService.invalidateLegacyDriverSessions();
  // The hosted review has its own staff registry and never bootstraps a missing account.
  const reviewStaffFile = isDispatchSimulation && process.env.BOLT_DEMO_R4_STAFF === '1'
    ? path.join(process.cwd(), '.bolt-private', 'r4-staff', 'persisted-admin-auth.json') : undefined;
  if (reviewStaffFile && (!fs.lstatSync(reviewStaffFile).isFile() || process.env.BOLT_ADMIN_MFA_REQUIRED !== '1'))
    throw Error('El acceso del personal de prueba requiere recuperar su almacén privado.');
  let demoEmail;
  if (reviewStaffFile && process.env.BOLT_DEMO_COORD_EMAIL_LOGIN === '1') {
    const marker = (name: string) => JSON.parse(fs.readFileSync(path.join(process.cwd(), '.bolt-private', name), 'utf8'));
    const hosted = marker('hosted-demo.json'), staff = marker('r4-staff-required.json');
    const keyId = crypto.createHash('sha256').update(Buffer.from(process.env.BOLT_ADMIN_MFA_KEY || '', 'base64')).digest('hex');
    if (!firstPartySessionsEnabled() || process.env.BOLT_SESSION_ENV !== 'demo' ||
        hosted.kind !== 'BOLT_MEETING_DEMO' || hosted.version !== 1 || staff.kind !== 'BOLT_R4_STAFF_REVIEW' ||
        staff.version !== 1 || staff.keyId !== keyId) throw Error('No se pudo verificar la instalación de ensayo de Coordinación.');
    demoEmail = {recipient:process.env.BOLT_DEMO_COORDINATION_EMAIL_TO ?? '', service:() => createDemoCoordinationEmail(process.env)};
  }
  const adminAuthService = new AdminAuthService(reviewStaffFile, isDispatchSimulation
    ? { mode: 'isolated', demoEmail } : { mode: 'managed', env: process.env });
  if(isDispatchSimulation && adminAuthService.isSetupRequired()) {const fixture=JSON.parse(fs.readFileSync(path.join(process.cwd(),'.bolt-private','dispatch-simulation.json'),'utf8'));adminAuthService.setupMasterAdmin({...fixture.admin,name:'Administración simulada'});}
  catalogOperations.initializeOrderTracking();
  // Register newly introduced demo variants on startup, before any read-only quote can reach them.
  if (isDispatchSimulation) catalogOperations.getProducts();
  const app = express();
  const stageWebhook = dispatchStageWebhookConfig(isDispatchSimulation, process.env);
  const orderUpdates = new OrderUpdates(ordersRepository);
  const monitoring = createServiceMonitoring({
    env: isDispatchSimulation ? { ...process.env, BOLT_ALERT_WEBHOOK_URL: undefined } : process.env,
  });
  monitoring.observeDispatchEvents(ordersRepository.dispatchState.events);
  app.disable('x-powered-by');
  app.use(['/admin', '/operacion', '/conductor', '/pedido', '/pedidos', '/confirmacion', '/cuenta', '/recuperar-seguimiento', '/simulacion'], (_req, res, next) => {
    res.set('Cache-Control', privateResponse);
    next();
  });
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', privateResponse);
    res.locals.requestId = crypto.randomUUID();
    res.set('X-Request-Id', res.locals.requestId);
    next();
  });
  const PORT = parseInt(process.env.PORT || '3000', 10);
  app.use('/api', monitoring.middleware);
  mountProductionHttp(app, process.env, isDispatchSimulation);
  if (kennedyCheckout && rappiCargo) mountKennedyCheckout(app, kennedyCheckout);
  app.get('/api/v1/kennedy-checkout', (req, res) => res.json({
    available: !!kennedyCheckout && !!rappiCargo && req.secure && Date.now() < kennedyCheckout.expiresAt,
  }));

  if(isDispatchSimulation)app.use((req,res,next)=>{if(!acceptsDemoOrigin({host:req.get('Host'),origin:req.get('Origin'),path:req.path,method:req.method,remoteAddress:req.socket.remoteAddress},PORT))return res.status(403).json({error:'Simulación disponible únicamente en su origen autorizado'});next()});
  mountApiRateLimit(app, {
    staff: token => adminAuthService.verifyStaffSession(token)?.userId,
    driver: token => dispatchService.authenticate(token),
    customer: req => customerAccounts.ratePrincipal(req),
    guest: req => guestSessionId(req, dispatchService.guestAccess),
  });
  const accountOrders = () => {
    const orders = ordersRepository.getAllOrders();
    return isDispatchSimulation ? orders.filter(order => !isCashReviewOrder(order)) : orders;
  };
  const customerAccounts = await mountCustomerAccounts(app,{
    list:accountOrders,
    authorizeGuest:(id,token,req)=>dispatchService.guestAccess.enabled && req
      ? dispatchService.guestAccess.allows(id,guestSessionId(req,dispatchService.guestAccess,true))
      : dispatchService.authorizeGuest(id,token),
    ...(dispatchService.guestAccess.needsHistoricalLinks && {
      importHistoricalLinks: links => {
        const ids = new Set(accountOrders().map(order => order.id));
        dispatchService.guestAccess.importHistoricalLinks(links.filter(link => ids.has(link.order_id)));
      },
    }),
    ...(dispatchService.guestAccess.enabled && {
      completeGuestLink:(req:Request,id:string,owner:string)=>dispatchService.guestAccess.link(id,owner,guestSessionId(req,dispatchService.guestAccess)),
    }),
    present:order=>customerOrderHistory(order,stores.find(store=>store.id===order.storeId)),
  },customerOverride, () => monitoring.workerFailure('customer_mail'));
  mountProductPhotoSearch(app, {catalog:()=>withoutRedundantCatalogCards(catalogOperations.getProducts().filter(p=>
    p.sku !== kennedyCabanosSku && (!p.status || p.status === 'ACTIVE'))), recognizer:photoRecognizer});
  const cargoWebhookSecret = process.env.BOLT_RAPPI_CARGO_WEBHOOK_SECRET;
  if (rappiCargo && cargoWebhookSecret) mountRappiCargoWebhook(app, dispatchService, cargoWebhookSecret);
  const parseJson = express.json({ limit: '15mb' });
  app.use((req, res, next) => req.method === 'PUT' && req.path.toLowerCase().replace(/\/$/, '') === boltAdminPhotoPath
    ? next()
    : parseJson(req, res, next));
  app.use('/api/v1', (_req,_res,next) => catalogRequest.run({}, next));
  const uploadsRoot = path.join(process.cwd(), 'public', 'uploads');
  const catalogUploadDir = path.join(uploadsRoot, 'catalog');
  app.use('/uploads/catalog', express.static(catalogUploadDir, { setHeaders: res => res.setHeader('Cache-Control', revalidate) }));

  // Función para validar encabezados binarios y guardar imagen en public/uploads/catalog
  function saveBase64Image(dataUrl: string, originalFilename?: string): { url: string; filename: string; size: number } {
    const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+_-]+);base64,(.+)$/);
    if (!match) {
      throw new Error('Formato de imagen inválido. Debe ser una imagen en Base64 (data:image/...).');
    }

    const mimeType = match[1].toLowerCase();
    const base64Data = match[2];
    const buffer = Buffer.from(base64Data, 'base64');

    // Validar tamaño máximo 5 MB
    const maxSizeBytes = 5 * 1024 * 1024;
    if (buffer.length > maxSizeBytes) {
      throw new Error('La imagen excede el límite permitido de 5 MB.');
    }

    // Validar encabezados binarios (Magic Bytes) según el tipo de archivo
    let ext = 'jpg';
    if (mimeType === 'image/jpeg' || mimeType === 'image/jpg') {
      if (buffer.length < 3 || buffer[0] !== 0xFF || buffer[1] !== 0xD8 || buffer[2] !== 0xFF) {
        throw new Error('Encabezado de imagen JPEG corrupto o no válido.');
      }
      ext = 'jpg';
    } else if (mimeType === 'image/png') {
      if (buffer.length < 8 || buffer[0] !== 0x89 || buffer[1] !== 0x50 || buffer[2] !== 0x4E || buffer[3] !== 0x47) {
        throw new Error('Encabezado de imagen PNG corrupto o no válido.');
      }
      ext = 'png';
    } else if (mimeType === 'image/webp') {
      const riff = buffer.subarray(0, 4).toString('ascii');
      const webp = buffer.subarray(8, 12).toString('ascii');
      if (riff !== 'RIFF' || webp !== 'WEBP') {
        throw new Error('Encabezado de imagen WEBP corrupto o no válido.');
      }
      ext = 'webp';
    } else if (mimeType === 'image/gif') {
      const gif = buffer.subarray(0, 3).toString('ascii');
      if (gif !== 'GIF') {
        throw new Error('Encabezado de imagen GIF corrupto o no válido.');
      }
      ext = 'gif';
    } else {
      throw new Error(`Tipo de imagen no admitido (${mimeType}). Formatos soportados: JPEG, PNG, WEBP, GIF.`);
    }

    if (!fs.existsSync(catalogUploadDir)) {
      fs.mkdirSync(catalogUploadDir, { recursive: true });
    }

    const cleanBaseName = originalFilename
      ? path.basename(originalFilename).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 25)
      : 'foto';
    const uniqueFilename = `img-${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${cleanBaseName}.${ext}`;
    const filePath = path.join(catalogUploadDir, uniqueFilename);

    fs.writeFileSync(filePath, buffer);

    return {
      url: `/uploads/catalog/${uniqueFilename}`,
      filename: uniqueFilename,
      size: buffer.length,
    };
  }

  // Middleware estricto de autenticación administrativa (no permite bypass por x-actor-role sin token válido)
  function requireAdminAuth(req: Request, res: Response, next: () => void) {
    const token = staffToken(req);
    if (!token) {
      return res.status(401).json({
        error: 'Acceso denegado: Se requiere un token de sesión de administrador válido.',
        code: 'UNAUTHORIZED',
      });
    }

    const session = adminAuthService.verifySession(token, !['GET', 'HEAD', 'OPTIONS'].includes(req.method));

    if (!session || session.role !== 'ADMINISTRADOR') {
      return res.status(403).json({
        error: 'Sesión administrativa inválida o expirada. Por favor inicia sesión nuevamente.',
        code: 'FORBIDDEN',
      });
    }

    (req as any).adminSession = session;
    next();
  }

  function recentStaffFactor(operation: string) {
    return (req: Request, res: Response, next: NextFunction) => {
      if (authorizeRecentMfa(adminAuthService, req, res, operation)) next();
    };
  }

  mountStaffMfa(app, adminAuthService);
  const demoDrillAvailable = Boolean(reviewStaffFile && firstPartySessionsEnabled() &&
    adminAuthService.isMfaRequired() && process.env.BOLT_DEMO_R6_DRILL === '1');
  if (demoDrillAvailable) mountAvailabilityDrill(app, requireAdminAuth);
  app.get('/api/v1/admin/observability', requireAdminAuth, (_req, res) => {
    res.json({
      ...(demoDrillAvailable && {demoDrillAvailable: true}),
      service: monitoring.snapshot(),
      operations: operationalMetrics({
        orders: ordersRepository.getAllOrders(),
        runs: Object.values(ordersRepository.dispatchState.runs),
        demo: isDispatchSimulation,
      }),
    });
  });
  mountDispatchRoutes(app,dispatchService,ordersRepository,requireAdminAuth,recentStaffFactor('manage_driver_access'));
  mountTrackingRecovery(app,ordersRepository,dispatchService,requireAdminAuth);
  if(simulationProvider)mountDispatchSimulation(app,dispatchService,ordersRepository,transportRepository,currentSalesProducts,()=>stores,simulationProvider,requireAdminAuth,()=>adminAuthService.isMfaRequired());
  else app.get('/api/v1/simulation',(_q,res)=>res.json({enabled:false}));
  app.use('/api/v1/operations',requireAdminAuth);
  mountOrderAccess(app,dispatchService,token=>adminAuthService.verifySession(token),customerAccounts.authorizeOrder);
  const deliveryPush = webPushConfig && new DeliveryWebPush(ordersRepository,
    (run, order) => dispatchService.cargoLocationForRun(run, order), sendDeliveryPush(webPushConfig));
  if (deliveryPush && webPushConfig) mountDeliveryWebPush(app, deliveryPush, webPushConfig);
  mountEntrancePhotos(app,ordersRepository,dispatchService,path.join(process.env.BOLT_DATA_DIR || path.join(process.cwd(),'src/data'),'private-entrance-photos'));
  // The worker searches only after preparation and reconciles existing reservations by their durable reference.
  let dispatchTickRunning=false;
  const dispatchTimer = setInterval(async () => {
    if (dispatchTickRunning || !Object.keys(ordersRepository.dispatchState.runs).length) return;
    dispatchTickRunning = true;
    try {
      await dispatchService.tick();
      customerDemoDispatch?.tick();
    } catch {
      monitoring.workerFailure('dispatch');
    } finally {
      dispatchTickRunning = false;
      monitoring.observeDispatchEvents(ordersRepository.dispatchState.events);
    }
  }, 1000);
  dispatchTimer.unref();

  // ==========================================
  // /api/v1 ROUTES
  // ==========================================

  const releaseSha = process.env.BOLT_RELEASE_SHA || process.env.RENDER_GIT_COMMIT || process.env.RAILWAY_GIT_COMMIT_SHA;
  // Health check
  app.get('/api/v1/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      service: 'Bolt Pets Authoritative Backend',
      version: '1.0.0',
      revision: /^[a-f0-9]{40}$/.test(releaseSha || '') ? releaseSha : null,
      ...(pilot && { pilot: { storeIds: pilot.storeIds, checkoutHold: pilotCheckoutHeld ? pilotCheckoutHold.code : undefined } }),
      catalogSource: 'LOCAL_CATALOG',
      timezone: 'America/Bogota',
      locale: 'es-CO',
      storesCount: activeStores().length,
      totalProductosAgrupados: catalogRepository.getAllProducts(true).length,
      totalVariantes: localCatalogService.getTotalVariantsCount(),
      productosActivos: catalogRepository.getAllProducts(false).length,
      timestamp: new Date().toISOString(),
    });
  });

  // Resumen del catálogo local estructurado
  app.get('/api/v1/catalog/summary', (req: Request, res: Response) => {
    const summary = localCatalogService.getSummary();
    publicCatalogHeaders(req, res);
    res.json(summary);
  });

  // Inventario privado status
  app.get('/api/v1/inventory/status', requireAdminAuth, (_req: Request, res: Response) => {
    res.json({
      found: privateInventoryStatus.fileFound,
      message: privateInventoryStatus.message,
      productsCount: currentSalesProducts().length,
    });
  });

  // Stores
  app.get('/api/v1/stores', (_req: Request, res: Response) => {
    res.json(activeStores());
  });

  // Only the unfiltered catalog and the active store lists have a bounded key space.
  let listedProducts: readonly Product[] | undefined;
  const publicListings = new Map<string, {body: Buffer; etag: string}>();
  const sendListing = (res: Response, entry: {body: Buffer; etag: string}) =>
    res.set({'Content-Type':'application/json; charset=utf-8', ETag:entry.etag}).send(entry.body);

  // Catalog
  app.get('/api/v1/catalog', (req: Request, res: Response) => {
    const { category, species, storeId, q } = req.query;
    const source = catalogOperations.publicCatalog(ordersRepository.inventoryCacheRevision);
    if (source !== listedProducts) {
      publicListings.clear();
      listedProducts = source;
    }
    const invited = !!kennedyCabanos && hasKennedyCheckout(kennedyCheckout, req);
    if (kennedyCabanos) res.vary('Cookie');
    const cacheKey = !invited && !category && !species && !q && (!storeId || activeStores().some(store => store.id === storeId))
      ? String(storeId || 'all') : undefined;
    const saved = cacheKey && publicListings.get(cacheKey);
    if (saved) {
      publicCatalogHeaders(req, res);
      return sendListing(res, saved);
    }
    let filtered = source.filter(p => !isDispatchSimulation || (p.id !== BOLT_ADMIN_DEMO_PRODUCT_ID && p.id !== cashDemoSku &&
      (p.id !== CASH_REVIEW_SKU || q === CASH_REVIEW_SKU)));
    filtered = invited ? kennedyCatalog(filtered) : filtered.filter(p => p.sku !== kennedyCabanosSku);

    // La edición y consulta de productos retirados corresponde a /admin/catalog.
    filtered = filtered.filter(p => !p.status || p.status === 'ACTIVE');

    // 3. Organiza los productos según bodegaIds. Una lista vacía no significa disponibilidad en todas las bodegas.
    if (storeId) {
      const storeIdStr = String(storeId);
      const storeObj = activeStores().find(s => s.id === storeIdStr || s.shopifyLocationGid === storeIdStr);
      if (!storeObj) {
        publicCatalogHeaders(req, res);
        return res.json([]);
      }

      filtered = filtered.filter(p => {
        if (!p.bodegaIds) return true;
        if (p.bodegaIds.length === 0) return false; // Una lista vacía no significa disponibilidad en todas las bodegas
        return p.bodegaIds.includes(storeObj.id) || (!!storeObj.shopifyLocationGid && p.bodegaIds.includes(storeObj.shopifyLocationGid));
      });
    }

    // Leave the unfiltered feed intact so previously saved cart IDs still resolve.
    if (category || species || storeId || q) {
      const scope=stores.find(s=>s.id===storeId || s.shopifyLocationGid===storeId)?.id;
      filtered=withoutRedundantCatalogCards(filtered,scope);
    }

    if (typeof category === 'string' && category && category !== 'Todo') {
      filtered = filtered.filter(p => matchesCatalogCategory(p, category));
    }
    if (species && species !== 'Todos') {
      filtered = filtered.filter(p => p.species === species || p.species === 'Ambos');
    }
    if (q) {
      const queryStr = String(q).toLowerCase();
      filtered = filtered.filter(p =>
        p.name.toLowerCase().includes(queryStr) ||
        p.brand.toLowerCase().includes(queryStr) ||
        p.sku.toLowerCase().includes(queryStr) ||
        (p.activeIngredient && p.activeIngredient.toLowerCase().includes(queryStr)) ||
        (p.tags && p.tags.some(t => t.toLowerCase().includes(queryStr)))
      );
    }

    if (invited) res.set('Cache-Control', 'private, no-store');
    else publicCatalogHeaders(req, res);
    if (cacheKey) {
      const body = Buffer.from(JSON.stringify(filtered));
      const etag = '"' + crypto.createHash('sha256').update(body).digest('base64url') + '"';
      const entry = {body, etag};
      publicListings.set(cacheKey, entry);
      return sendListing(res, entry);
    }
    res.json(filtered);
  });

  const hasDemoTrackingApproval = (order: Order) =>
    isApprovedDemoTracking(order, isDispatchSimulation, process.env.BOLT_DEMO_TRACKING_APPROVAL_ORDER_ID) &&
    dispatchService.customerDispatches(order.id).length === 0;
  function dispatchSummary(order: Order) {
    return {
      ...(hasDemoTrackingApproval(order) && { demoTrackingPreview: true as const }),
      ...(isDispatchSimulation && (isBoltCustomerDemoOrder(order) || isCashReviewOrder(order)) && { demoCustomerCheckout: true as const }),
      dispatchStatusMessage: dispatchService.customerMessage(order.id),
      dispatches: dispatchService.customerDispatches(order.id),
    };
  }
  function presentOrder(order: Order) {
    return { ...customerOrderDetail(order, stores.find(s => s.id === order.storeId)), ...dispatchSummary(order) };
  }
  function presentStaffOrder(order: Order) {
    return { ...staffOrderDetail(order, stores.find(s => s.id === order.storeId)), ...dispatchSummary(order) };
  }
  function presentForRequester(req: Request, order: Order) {
    return (req as any).adminSession ? presentStaffOrder(order) : presentOrder(order);
  }

  if (isDispatchSimulation) {
    const scenarioStore = () => stores.find(store => store.id === BOLT_ADMIN_DEMO_STORE_ID);
    const handleScenario = (res: Response, action: () => unknown) => {
      res.set('Cache-Control', 'no-store');
      try {
        res.json(action());
      } catch (error) {
        if (error instanceof DispatchError) return res.status(error.status).json({ error: error.message, code: error.code });
        console.error('[BOLT Cliente] El pedido de simulación no pudo completarse.');
        return res.status(500).json({ error: 'No se pudo crear el pedido de prueba.' });
      }
    };
    app.get('/api/v1/simulation/cash-review', (_req, res) => {
      res.set('Cache-Control', 'no-store').json({enabled: true, productId: CASH_REVIEW_SKU, variantId: CASH_REVIEW_SKU, stores: cashReviewStores(activeStores())});
    });
    app.get('/api/v1/simulation/customer-checkout', (_req, res) => {
      handleScenario(res, () => boltCustomerDemoCheckout(currentSalesProducts(), scenarioStore()));
    });
    app.post('/api/v1/simulation/customer-checkout', (req, res) => {
      const requestId = req.get('Idempotency-Key');
      if (!requestId || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
        return res.status(400).json({ code: 'IDEMPOTENCY_REQUIRED', error: 'Envía un identificador de confirmación válido.' });
      }
      const verifier = checkoutVerifier(req, res, requestId, dispatchService.guestAccess);
      if (!verifier) return checkoutProofRequired(res);
      handleScenario(res, () => {
        const order = createBoltAdminDemoOrder({
          requestId, checkoutAttemptVerifier: verifier, guestSession:guestSessionId(req, dispatchService.guestAccess),
          origin: 'customer',
          catalog: currentSalesProducts(),
          store: scenarioStore(),
          dispatch: dispatchService,
        });
        return {
          order: presentOrder(order),
          ...(!dispatchService.guestAccess.enabled && {guestAccessToken: dispatchService.guestToken(order)}),
          trackingPath: '/pedido/' + encodeURIComponent(order.id),
        };
      });
    });
  } else {
    app.get('/api/v1/simulation/cash-review', (_req, res) => res.set('Cache-Control', 'no-store').json({ enabled: false }));
    app.all('/api/v1/simulation/customer-checkout', (_req, res) => res.status(404).json({ error: 'Simulación no disponible.' }));
  }

  // Authoritative Delivery Quote Endpoint
  app.post('/api/v1/delivery/quote', (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');
    const quote=quoteForPurchase(req.body, undefined, undefined, undefined, !!rappiCargo && hasKennedyCheckout(kennedyCheckout, req));
    return res.json({...quote,warehouse:describeWarehouse(stores.find(store=>store.id===quote.assignedStoreId))});
  });

  const limitGeocode = providerRouteLimit('GEOCODE');
  // Reverse Geocoding Proxy (Google Maps Platform Geocoding API)
  app.get('/api/v1/geocode/reverse', async (req: Request, res: Response) => {
    const { lat, lng } = req.query;
    if (typeof lat !== 'string' || typeof lng !== 'string' || !lat.trim() || !lng.trim() || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng)) || Math.abs(Number(lat)) > 90 || Math.abs(Number(lng)) > 180) {
      return res.status(400).json({ error: 'Faltan parámetros lat y lng' });
    }

    const apiKey = process.env.GOOGLE_MAPS_SERVER_API_KEY?.trim() || '';
    res.set('Cache-Control','no-store');
    const unavailable = (outcome: GeocodingOutcome) => {
      monitoring.recordGeocoding('reverse', outcome);
      return res.status(503).json({error:'La búsqueda de dirección está temporalmente fuera de servicio.'});
    };
    if (!apiKey) return unavailable('NOT_CONFIGURED');
    return limitGeocode(req, res, async () => {
      try {
        const params = new URLSearchParams({latlng:`${Number(lat)},${Number(lng)}`});
        const reply = await consultGeocoding(params, apiKey, 5000, fetch);
        if (reply.outcome === 'NO_RESULTS') {
          monitoring.recordGeocoding('reverse', reply.outcome);
          return res.status(404).json({error:'No se encontraron resultados de dirección', status:'ZERO_RESULTS'});
        }
        if (reply.outcome !== 'OK') return unavailable(reply.outcome);
        const first = reply.results[0];
        if (!first?.formatted_address?.trim()) return unavailable('UNAVAILABLE');
        const raw = first.formatted_address;
        let address = raw
          .replace(/,\s*Bogotá,\s*D\.C\.,\s*Bogotá,\s*Bogotá,\s*D\.C\./gi, ', Bogotá')
          .replace(/,\s*Bogotá,\s*D\.C\./gi, ', Bogotá')
          .replace(/,\s*Cundinamarca/gi, '')
          .trim();

        const territory = parseAddressComponents(first.address_components);
        const resolved = enrichDestination({...territory, coordinates: {lat:Number(lat),lng:Number(lng)}});

        monitoring.recordGeocoding('reverse', 'OK');
        return res.json({
          address,
          formattedAddress: address,
          rawAddress: raw,
          municipality: resolved.municipality || territory.municipality,
          countryCode: resolved.countryCode || territory.countryCode,
          locality: resolved.locality,
          neighborhood: territory.neighborhood,
          status: 'OK',
        });
      } catch {
        return unavailable('UNAVAILABLE');
      }
    });
  });

  // Forward Geocoding Proxy (Google Maps Platform Geocoding API)
  app.get('/api/v1/geocode/forward', async (req: Request, res: Response) => {
    const { address } = req.query;
    if (!address) {
      return res.status(400).json({ error: 'Parámetro address requerido' });
    }

    const apiKey = process.env.GOOGLE_MAPS_SERVER_API_KEY?.trim() || '';
    const municipality=typeof req.query.municipality==='string' ? req.query.municipality : '';
    const query = String(address).slice(0, 500), city = municipality.slice(0, 100);
    const lookup = async () => {
      const result = await searchDeliveryAddress(query, city, apiKey, fetch, outcome => monitoring.recordGeocoding('forward', outcome));
      if (isDispatchSimulation && process.env.BOLT_DEMO_BOGOTA_CADASTRE === '1' && result.status === 'NO_RESULTS') {
        const official = await findBogotaCadastreAddress(query, city);
        if (official) return res.set('Cache-Control', 'no-store').json(official);
      }
      return res.set('Cache-Control', 'no-store').json(result);
    };
    if (!apiKey || !city.trim() || !query.trim()) return lookup();
    return limitGeocode(req, res, lookup);
  });

  const guestAccess = dispatchService.guestAccess;
  mountCheckoutAttempt(app, guestAccess);
  if (guestAccess.enabled) {
    app.get('/api/v1/guest/session', (req,res) => guestSessionId(req, guestAccess, true)
      ? res.json({ready:true}) : checkoutProofRequired(res));
    app.get('/api/v1/guest/orders', (req,res) => {
      const orders = guestAccess.list(guestSessionId(req, guestAccess, true));
      res.json(orders.map(order => customerOrderHistory(order, stores.find(store => store.id === order.storeId))));
    });
    app.post('/api/v1/guest/orders/:id/exchange', (req,res,next) => {
      try { res.json(guestAccess.exchange(req.params.id, req.get('X-Order-Token'), guestSessionId(req, guestAccess, true))); }
      catch(error) {
        if (error instanceof DispatchError) return res.status(error.status).json({code:error.code, error:error.message});
        next(error);
      }
    });
  }

  // Create Order with transactional stock reservation & delivery policy validation
  type ReviewActor = {id:string; role:'ADMINISTRADOR'|'BODEGA'; name?:string};
  type PurchaseReview = {order:Order; actor:ReviewActor; catalog:Product[]; mapOrder?:(order:Order)=>unknown};
  const createPurchase = async (req: Request, res: Response, review?:PurchaseReview) => {
    const reviewingOrder=review?.order;
    const internalCheckout = !review && !!rappiCargo && hasKennedyCheckout(kennedyCheckout, req);
    const catalog = review?.catalog ?? currentSalesProducts();
    const purchaseCatalog = internalCheckout ? kennedyCatalog(catalog) : catalog;
    try {
      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        return res.status(400).json({ code: 'INVALID_ORDER', error: 'Envía los datos del pedido.' });
      }
      const cashBasket = isDispatchSimulation ? cashReviewBasket(req.body.items) : undefined;
      const creationRequestId=req.get('Idempotency-Key');
      if(!creationRequestId) return res.status(400).json({code:'IDEMPOTENCY_REQUIRED',error:'Falta el identificador estable de confirmación. Actualiza e intenta nuevamente.'});
      const creationRequestFingerprint=crypto.createHash('sha256').update(JSON.stringify(req.body)).digest('hex');
      const accountId: string | undefined = cashBasket === 'review' ? undefined : (req as any).customerAccountId;
      const verifier = !reviewingOrder && !accountId ? checkoutVerifier(req, res, creationRequestId, guestAccess) : undefined;
      const guestSession = !reviewingOrder && !accountId ? guestSessionId(req, guestAccess) : undefined;
      const checkoutReceipt = (order: Order) => ({
        ...presentOrder(order),
        ...(!guestAccess.enabled && !accountId && !order.customerAccountId && {guestAccessToken: dispatchService.guestToken(order)}),
      });
      if(!reviewingOrder) {
        if(creationRequestId.length>150) return res.status(400).json({error:'Identificador de solicitud inválido'});
        const previous=ordersRepository.getOrderByCreationRequest(creationRequestId);
        if (previous) {
          const owns = accountId
            ? await customerAccounts.authorizeOrder(req, previous.id)
            : !previous.customerAccountId && (guestAccess.enabled ? guestAccess.allows(previous.id, guestSession) :
              sameCheckoutAttempt(previous, verifier) || dispatchService.authorizeGuest(previous.id, req.get('X-Order-Token')));
          if (!owns || previous.creationRequestFingerprint !== creationRequestFingerprint) {
            return res.status(409).json({ code:'CHECKOUT_REVIEW_REQUIRED', error: 'No se pudo recuperar esta confirmación. Consulta tu historial o recupera el seguimiento privado.' });
          }
          return res.status(200).json(checkoutReceipt(previous));
        }
      }
      const {
        storeId,
        items: submittedItems,
        customer,
        deliveryAddress: rawDeliveryAddress,
        paymentMethod: submittedPaymentMethod,
        tip = 0,
        deliveryMode: requestedDeliveryMode,
        scheduledWindow,
      } = req.body;

      if (submittedPaymentMethod !== 'CASH_ON_DELIVERY' && submittedPaymentMethod !== 'EFECTIVO') {
        const isOnlineMethod = ['WOMPI_CARD', 'WOMPI_PSE', 'WOMPI_BANCOLOMBIA'].includes(submittedPaymentMethod);
        return res.status(400).json(isOnlineMethod
          ? { code: 'PAYMENT_UNAVAILABLE', error: 'El pago en línea aún no está disponible. Selecciona efectivo contra entrega.' }
          : { code: 'INVALID_PAYMENT_METHOD', error: 'Selecciona un medio de pago válido.' });
      }

      // Honor the configured pilot mode before reserving inventory or creating a purchase.
      if (pilotCheckoutHeld && !internalCheckout) return res.status(503).json(pilotCheckoutHold);
      if (internalCheckout && !kennedyBasket(submittedItems, purchaseCatalog)) {
        return res.status(400).json({ code: 'KENNEDY_PILOT_SCOPE', error: 'La prueba admite una unidad de la referencia acordada.' });
      }

      if (!customer || !['name', 'phone', 'email'].every(field => typeof customer[field] === 'string' && customer[field].trim())) {
        return res.status(400).json({ error: 'Completa tus datos de contacto.' });
      }
      if(!Array.isArray(submittedItems)||!submittedItems.length) return res.status(400).json({error:'Carrito vacío'});
      if (isDispatchSimulation && submittedItems.some(item => item?.productId === cashDemoSku)) return res.status(400).json({error:'Usa la prueba de efectivo de las tres sedes.'});
      if (cashBasket === 'mixed') return res.status(400).json({code:'DEMO_BASKET_MIXED', error:'Prueba esta presentación en un carrito independiente.'});
      if (cashBasket === 'review' && req.body.requestDeliveryReview === true) return res.status(409).json({code:'DEMO_QUOTE_REQUIRED', error:'Selecciona una modalidad disponible y confirma su cotización de prueba.'});
      if (!allowLegacyDeliveryReview && !reviewingOrder && req.body.requestDeliveryReview === true) {
        return res.status(409).json({code:'QUOTE_CHANGED', error:'Actualiza la disponibilidad y confirma tu pedido desde el checkout.'});
      }
      const canonicalItems=new Map<string,any>();
      for(const item of submittedItems) {
        if (!item || typeof item !== 'object') return res.status(400).json({error:'Variante o cantidad inválida'});
        const p=purchaseCatalog.find(p=>p.id===item.productId);
        if(!p || p.status && p.status!=='ACTIVE' || !Number.isSafeInteger(item.quantity) || item.quantity<1) return res.status(400).json({error:'Variante o cantidad inválida'});
        if (demoGalleryProduct && (p.parentProductId ?? p.id) === demoGalleryProduct.id) {
          return res.status(400).json({ error: 'El producto de prueba de galería está disponible para consulta.' });
        }
        if(!Number.isFinite(p.price)||p.price<=0 || item.price!==p.price) return res.status(409).json({code:'PRICE_CHANGED',error:'El precio cambió o está pendiente. Actualiza el carrito y confirma nuevamente.'});
        const existing=canonicalItems.get(p.id);
        canonicalItems.set(p.id,{productId:p.id,sku:p.sku,name:p.name,brand:p.brand,presentation:p.presentation,image:p.image,price:p.price,weightKg:p.weightKg,requiresPrescription:p.requiresPrescription,quantity:(existing?.quantity||0)+item.quantity});
      }
      const items=Array.from(canonicalItems.values());
      const deliveryAddress = enrichDestination(rawDeliveryAddress);
      if (!deliveryAddress) {
        return res.status(400).json({ error: 'Faltan campos obligatorios para crear el pedido.' });
      }

      // 1. Resolución y validación territorial autoritativa
      const territoryAssignment = resolveTerritorialAssignment({
        municipality: deliveryAddress.municipality,
        locality: deliveryAddress.locality,
        address: deliveryAddress.address,
        coordinates: deliveryAddress.coordinates,
      });

      // Validar cobertura y límite de tiempo con el motor autoritativo si hay coordenadas
      let assignedStoreId = storeId;
      let evaluatedQuote: any = null;

      if (deliveryAddress.coordinates && !isNaN(deliveryAddress.coordinates.lat) && !isNaN(deliveryAddress.coordinates.lng)) {
        evaluatedQuote = quoteForPurchase({
          destination: deliveryAddress,
          items: items.map((i: any) => ({ productId: i.productId, quantity: i.quantity })),
          requestedMode: requestedDeliveryMode,
          scheduledWindow,
        },purchaseCatalog,ordersRepository.getAllOrders().filter(o=>o.id!==reviewingOrder?.id),reviewingOrder,internalCheckout);

        if(req.body.requestDeliveryReview===true && !reviewingOrder) {
          if(!evaluatedQuote.reviewRequestToken || req.body.reviewRequestToken!==evaluatedQuote.reviewRequestToken) return res.status(409).json({code:'REVIEW_CHANGED',error:'Actualiza el carrito antes de enviar la solicitud.'});
          const warehouse=stores.find(s=>s.id===evaluatedQuote.assignedStoreId && s.isActive);
          if(!warehouse)return res.status(400).json({error:'Sede no disponible.'});
          if(items.some(i=>{const p=purchaseCatalog.find(p=>p.id===i.productId)!;return p.bodegaIds && !p.bodegaIds.includes(warehouse.id) && !p.bodegaIds.includes(warehouse.shopifyLocationGid||'')}))return res.status(400).json({error:'Variante no asociada a la sede.'});
          if (!accountId && !verifier) return checkoutProofRequired(res);
          const pending=pendingDeliveryOrder({items,customer,address:deliveryAddress,store:warehouse,requestedMode:requestedDeliveryMode,creationRequestId,creationRequestFingerprint,checkoutAttemptVerifier:verifier,customerAccountId:accountId});
          const result=dispatchService.createOrder(pending,purchaseCatalog,warehouse,guestSession);
          if(!result.success)return res.status(400).json({error:result.error});
          return res.status(201).json(checkoutReceipt(result.order!));
        }
        // Si el cliente pide Envío Programado, validar que tenga cobertura programada, no esté vencido el corte y haya cupo
        if (requestedDeliveryMode === 'PROGRAMADO') {
          if (!evaluatedQuote.scheduledEligible) {
            return res.status(400).json({
              error: evaluatedQuote.message || 'Dirección fuera de la zona de cobertura metropolitana de entrega programada.',
              eligibilityStatus: evaluatedQuote.eligibilityStatus,
              code: evaluatedQuote.reasonCode,
            });
          }

          // Regla autoritativa: La bodega para pedidos programados es ESTRICTAMENTE la territorial (previene manipulación del navegador)
          assignedStoreId = territoryAssignment.assignedStoreId!;

          if (!scheduledWindow) return res.status(400).json({code:'MODE_UNAVAILABLE',error:'Selecciona una franja de entrega programada.'});
          if (scheduledWindow) {
            const canonicalSlot = evaluatedQuote.scheduledSlots.find((slot: any) =>
              slot.date === scheduledWindow.date &&
              (!scheduledWindow.slotId || slot.slotId === scheduledWindow.slotId) &&
              (!scheduledWindow.startTime || slot.startTime === scheduledWindow.startTime) &&
              (!scheduledWindow.windowId || slot.windowId === scheduledWindow.windowId));
            if(!canonicalSlot || canonicalSlot.cutoffPassed || canonicalSlot.availableCapacity<=0) return res.status(400).json({code:'SLOT_CAPACITY_EXCEEDED',error:'La franja seleccionada ya no está disponible. Elige otra franja.'});
            Object.assign(scheduledWindow, canonicalSlot);
            const bookingVal = validateScheduledBooking(scheduledWindow);
            if (!bookingVal.valid) {
              return res.status(400).json({
                error: bookingVal.reason || 'La franja de entrega programada seleccionada ya no está disponible.',
                code: 'CUTOFF_EXPIRED',
              });
            }
          }
        } else {
          // Si es Turbo o Turbo Dividido, debe ser ELIGIBLE
          if (evaluatedQuote.eligibilityStatus !== 'ELIGIBLE') {
            return res.status(400).json({
              error: evaluatedQuote.message,
              eligibilityStatus: evaluatedQuote.eligibilityStatus,
              code: evaluatedQuote.reasonCode || 'MODE_UNAVAILABLE',
              geographicDistanceMeters: evaluatedQuote.geographicDistanceMeters,
              roadDistanceMeters: evaluatedQuote.roadDistanceMeters,
            });
          }

          // Para Turbo, se usa la bodega ganadora de Turbo
          assignedStoreId = evaluatedQuote.assignedStoreId;
        }
      } else {
        return res.status(400).json({code:'ADDRESS_INCOMPLETE',error:'Confirma las coordenadas del destino antes de crear el pedido.'});
      }

      if(!evaluatedQuote?.transportPlan?.feasible || !evaluatedQuote.basketValidated) return res.status(400).json({code:evaluatedQuote?.reasonCode || 'CAPACITY_PENDING',error:evaluatedQuote?.message || 'Capacidad pendiente de verificar.'});
      if (internalCheckout && (assignedStoreId !== kennedyStoreId || evaluatedQuote.transportPlan.shipments.length !== 1)) {
        return res.status(409).json({ code: 'KENNEDY_PILOT_SCOPE', error: 'La dirección y la carga deben corresponder a una sola entrega de Kennedy.' });
      }
      if(!req.body.confirmationToken || req.body.confirmationToken!==evaluatedQuote.confirmationToken) return res.status(409).json({code:'QUOTE_CHANGED',error:'La distribución, disponibilidad o el costo cambió. Actualiza la cotización y confirma nuevamente.'});
      if(!Number.isSafeInteger(tip) || tip<0) return res.status(400).json({error:'Propina inválida.'});
      const assignedStore = stores.find(s => s.id === assignedStoreId);
      if (!assignedStore || !assignedStore.isActive) {
        return res.status(400).json({
          error: `La bodega territorial asignada (${territoryAssignment?.assignedStoreName || assignedStoreId}) se encuentra inactiva. No es posible trasladar el pedido a otra bodega sin autorización.`,
          code: 'STORE_INACTIVE',
        });
      }
      assignedStoreId = assignedStore.id;

      // Surface a change in this warehouse before the repository commits the whole reservation.
      for (const item of items) {
        const prod = purchaseCatalog.find(p => p.id === item.productId || p.productoId === item.productId || p.sku === item.productId);
        if (!prod) {
          return res.status(400).json({ error: `Producto no encontrado: ${item.productId}` });
        }
        if (prod.price <= 0) {
          return res.status(400).json({ error: `El producto "${prod.name}" es del catálogo referencial y no está habilitado para compra directa en línea.` });
        }
        if(prod.bodegaIds && !prod.bodegaIds.includes(assignedStore.id) && !prod.bodegaIds.includes(assignedStore.shopifyLocationGid||'')) return res.status(400).json({error:'Variante no asociada a la sede'});
        const currentStock = prod.stockByStore[assignedStoreId] || 0;
        const currentReserved = prod.reservedStockByStore[assignedStoreId] || 0;
        const availableToSell = currentStock - currentReserved;

        if (availableToSell - item.quantity < 0) {
          return res.status(400).json({
            code: 'INSUFFICIENT_STOCK',
            error: `Inventario insuficiente para ${prod.name} (${prod.sku}) en ${assignedStore.name}. Disponibles para venta: ${Math.max(0, availableToSell)}`,
          });
        }
      }

      // OrdersRepository reserves once, then the persisted order drives the inventory projection.
      const hasPrescriptionItem = items.some((i: any) => i.requiresPrescription);
      const subtotal = items.reduce((acc: number, curr: any) => acc + (curr.price * curr.quantity), 0);
      const totalWeightKg = evaluatedQuote.totalWeightKg;
      const {shipping,serviceFee}=evaluatedQuote.charges;
      const total = subtotal + shipping + serviceFee + tip;
      const isAdminDemoOrder = isDispatchSimulation && isBoltAdminDemoOrder(reviewingOrder);
      if (!Number.isSafeInteger(total) || total <= 0) return res.status(400).json({error:'El total del pedido no es válido.'});
      const cashToCollect = isAdminDemoOrder || cashBasket === 'review' ? 0 : total;
      const random4DigitCode = crypto.randomInt(1000,10000).toString();
      const usedDeliveryCodes=new Set([random4DigitCode]);
      const nextDeliveryCode=()=>{let code:string;do{code=crypto.randomInt(1000,10000).toString();}while(usedDeliveryCodes.has(code));usedDeliveryCodes.add(code);return code;};
      const newOrderNum = `#BP-${crypto.randomUUID().slice(0,8).toUpperCase()}`;
      const effectiveDeliveryMode = requestedDeliveryMode==='PROGRAMADO' ? 'PROGRAMADO' : evaluatedQuote.recommendedMode;
      const isSplitOrder = evaluatedQuote.transportPlan.shipments.length>1;

      // ETA calculado dinámicamente según la cotización
      const estimatedMinutes = evaluatedQuote?.estimatedMinutes || (effectiveDeliveryMode === 'PROGRAMADO' ? 180 : 25);
      const promiseEnd = effectiveDeliveryMode === 'PROGRAMADO' && scheduledWindow
        ? `${scheduledWindow.date}T${scheduledWindow.endTime}:00-05:00`
        : new Date(Date.now() + estimatedMinutes * 60 * 1000).toISOString();

      const newOrderId = reviewingOrder?.id || `ORD-${crypto.randomUUID()}`;

      // Generar envíos hijos si es Turbo Dividido
      let childShipments: any[] | undefined = undefined;
      if (isSplitOrder && evaluatedQuote?.turboDividido?.shipments) {
        let accumulatedCash = 0;
        childShipments = evaluatedQuote.turboDividido.shipments.map((plan: any, idx: number) => {
          const isLast = idx === evaluatedQuote.turboDividido.shipments.length - 1;
          
          // Asignación proporcional de efectivo contra entrega
          let shipmentCash = 0;
          if (cashToCollect > 0) {
            if (isLast) {
              shipmentCash = Math.max(0, cashToCollect - accumulatedCash);
            } else {
              const proportion = subtotal > 0 ? plan.subtotal / subtotal : 1 / evaluatedQuote.turboDividido.shipments.length;
              shipmentCash = Math.round(cashToCollect * proportion);
              accumulatedCash += shipmentCash;
            }
          }

          // Convertir ítems del plan a OrderItem completo
          const shipmentItems = plan.items.map((pi: any) => {
            const catalogItem = items.find((it: any) => it.productId === pi.productId);
            return {
              productId: pi.productId,
              sku: catalogItem?.sku || `SKU-${pi.productId}`,
              name: catalogItem?.name || pi.name,
              brand: catalogItem?.brand || 'Bolt Pets',
              presentation: catalogItem?.presentation || '',
              price: pi.price,
              quantity: pi.quantity,
              image: catalogItem?.image || '',
              weightKg: pi.unitWeightKg,
              requiresPrescription: !!catalogItem?.requiresPrescription,
              picked: false,
            };
          });

          return {
            shipmentId: `${newOrderId}-S${idx + 1}`,
            storeId: assignedStoreId,
            transportLoad: evaluatedQuote.transportPlan.shipments[idx],
            shipmentIndex: idx + 1,
            shipmentCount: evaluatedQuote.turboDividido.shipments.length,
            parentOrderId: newOrderId,
            childOrderId: `${newOrderId}-${String(idx+1).padStart(2,'0')}`,
            items: shipmentItems,
            weightKg: plan.weightKg,
            weightGrams: plan.weightGrams,
            subtotal: plan.subtotal,
            cashToCollect: shipmentCash,
            fulfillmentStatus: 'CONFIRMADO',
            secretDeliveryCode: nextDeliveryCode(),
            estimatedDeliveryMinutes: plan.estimatedArrivalSeconds/60 || estimatedMinutes,
            timestamps: {
              confirmedAt: new Date().toISOString(),
            },
          };
        });
      }

      if (!reviewingOrder && !accountId && !verifier) return checkoutProofRequired(res);
      const newOrder: Order = {
        ...(cashBasket === 'review' && {demoCustomerCheckout:true as const}),
        ...(isDispatchSimulation && !reviewingOrder && {demoStockPreparation:true as const}),
        ...(verifier && {checkoutAttemptVerifier:verifier}),
        ...(accountId && {customerAccountId:accountId}),
        creationRequestId, creationRequestFingerprint,
        ...(internalCheckout && { kennedyCheckoutInvite: kennedyCheckout!.inviteHash, kennedyCheckoutParcel: kennedyCheckout!.parcel }),
        transportConfirmation: evaluatedQuote.confirmationToken,
        transportLoad: !isSplitOrder ? evaluatedQuote.transportPlan.shipments[0] : undefined,
        id: newOrderId,
        orderNumber: newOrderNum,
        createdAt: new Date().toISOString(),
        storeId: assignedStoreId,
        storeName: assignedStore.name,
        deliveryMode: effectiveDeliveryMode,
        scheduledWindow: effectiveDeliveryMode === 'PROGRAMADO' ? (scheduledWindow || evaluatedQuote?.scheduledSlots?.[0]) : undefined,
        isSplitOrder,
        shipmentCount: childShipments ? childShipments.length : undefined,
        childShipments,
        customer,
        deliveryAddress: {
          ...deliveryAddress,
          municipality: territoryAssignment?.municipality || deliveryAddress.municipality || 'Bogotá D.C.',
          locality: territoryAssignment?.locality || deliveryAddress.locality,
          territoryInfo: territoryAssignment || undefined,
        },
        items,
        totals: {
          subtotal,
          discount: 0,
          shipping,
          serviceFee,
          tip,
          total,
          totalWeightKg,
        },
        payment: {
          method: 'CASH_ON_DELIVERY',
          status: 'PENDIENTE',
          cashToCollect,
          cashSettled: false,
        },
        prescriptionReview: hasPrescriptionItem
          ? reviewingOrder?.prescriptionReview && reviewingOrder.prescriptionReview.status !== 'NO_REQUIERE'
            ? reviewingOrder.prescriptionReview
            : { status: 'PENDIENTE_REVISION' }
          : { status: 'NO_REQUIERE' },
        fulfillmentStatus: 'CONFIRMADO',
        secretDeliveryCode: random4DigitCode,
        estimatedDeliveryMinutes: estimatedMinutes,
        originalPromiseWindow: {
          start: new Date().toISOString(),
          end: promiseEnd,
        },
        deliveryQuoteSnapshot: evaluatedQuote ? {
          quoteId: evaluatedQuote.quoteId,
          geographicDistanceMeters: evaluatedQuote.geographicDistanceMeters,
          roadDistanceMeters: evaluatedQuote.roadDistanceMeters,
          totalSeconds: evaluatedQuote.etaComponents?.totalSeconds || (estimatedMinutes * 60),
          estimatedMinutes,
          configVersion: evaluatedQuote.configVersion || DELIVERY_CONFIG.configVersion,
          assignedStoreId,
          ...(evaluatedQuote.etaComponents && {
            afterPickupSeconds: evaluatedQuote.etaComponents.roadTravelSeconds + evaluatedQuote.etaComponents.customerHandoffSeconds +
              evaluatedQuote.etaComponents.operationalBufferSeconds,
            afterArrivalAtWarehouseSeconds: evaluatedQuote.etaComponents.pickupHandoffSeconds +
              evaluatedQuote.etaComponents.roadTravelSeconds + evaluatedQuote.etaComponents.customerHandoffSeconds +
              evaluatedQuote.etaComponents.operationalBufferSeconds,
          }),
        } : undefined,
        timestamps: {
          confirmedAt: new Date().toISOString(),
        },
      };

      if(reviewingOrder && newOrder.storeId!==reviewingOrder.storeId)return res.status(409).json({error:'La revisión debe conservar la sede asignada.'});
      if (cargoOnly || internalCheckout) {
        const deliveries = newOrder.childShipments?.map(shipment => ({ shipment, cashCOP: shipment.cashToCollect })) ??
          [{ shipment: newOrder, cashCOP: cashToCollect }];
        if (deliveries.some(({ shipment, cashCOP }) => !rappiCargo?.provider.acceptsShipment({
          storeId: newOrder.storeId,
          mode: newOrder.deliveryMode ?? '',
          cashCOP,
          shipment: providerShipment(newOrder, shipment),
        }))) {
          return res.status(409).json({
            code: 'CARGO_SHIPMENT_UNAVAILABLE',
            error: 'Rappi Cargo no admite esta entrega. Revisa el nombre y apellido, el celular, el correo y los límites de recaudo y productos.',
          });
        }
      }
      if (internalCheckout && ordersRepository.getAllOrders().some(order => order.kennedyCheckoutInvite === kennedyCheckout!.inviteHash)) {
        return res.status(409).json({ code: 'KENNEDY_PILOT_USED', error: 'La invitación ya registró un pedido. Puedes seguirlo desde Pedidos.' });
      }
      const createResult = review
        ? dispatchService.confirmPendingOrder(review.order.id,newOrder,review.actor.id,req.body.customerAgreementReference,review.actor)
        : dispatchService.createOrder(newOrder, purchaseCatalog, assignedStore, guestSession);
      if (!createResult.success) {
        return res.status(400).json({ error: createResult.error });
      }
      const order=createResult.order!;
      return res.status(201).json(review ? (review.mapOrder ? review.mapOrder(order) : presentStaffOrder(order)) : checkoutReceipt(order));
    } catch (e: any) {
      if (e instanceof DispatchError) return res.status(e.status).json({code:e.code,error:e.message});
      return res.status(500).json({ code: 'ORDER_OPERATION_FAILED', error: 'No se pudo completar el pedido.', requestId: res.locals.requestId });
    }
  };
  app.post('/api/v1/orders', customerAccounts.attachOrderOwner, (req,res)=>createPurchase(req,res));
  function reviewCatalog(order: Order) {
    // The authorized pending request already reserved these lines at their original prices.
    const reservedItems = new Map<string, { quantity: number; price: number }>();
    for (const item of order.items) {
      const previous = reservedItems.get(item.productId);
      reservedItems.set(item.productId, { quantity: (previous?.quantity ?? 0) + item.quantity, price: previous?.price ?? item.price });
    }
    return currentSalesProducts().map(product => {
      const item = reservedItems.get(product.id);
      if (!item) return product;
      const sale = isDispatchSimulation ? activateBoltAdminDemoProduct(order, product) : product;
      return {
        ...sale,
        price: item.price,
        reservedStockByStore: {
          ...product.reservedStockByStore,
          [order.storeId]: Math.max(0, (product.reservedStockByStore[order.storeId] ?? 0) - item.quantity),
        },
      };
    });
  }
  function quotePendingDelivery(req:Request,res:Response,order:Order|undefined) {
    if(!order || order.deliveryReview?.status!=='PENDING' || order.fulfillmentStatus!=='PENDIENTE_CONFIRMACION')return res.status(409).json({error:'La solicitud ya no está pendiente.'});
    const requestedMode=req.body?.deliveryMode ?? order.deliveryReview.requestedMode ?? 'PROGRAMADO';
    if(!['TURBO','TURBO_DIVIDIDO','PROGRAMADO'].includes(requestedMode))return res.status(400).json({error:'Selecciona una modalidad válida.'});
    const catalog = reviewCatalog(order);
    const shortage = warehouseStockShortage(order.items, catalog, order.storeId);
    if (shortage) return res.status(409).json({code:'INSUFFICIENT_STOCK', error:`Inventario insuficiente para ${shortage.label} en ${order.storeName}. Disponibles: ${shortage.available}.`});
    const quote=quoteForPurchase({destination:order.deliveryAddress,items:order.items,requestedMode,scheduledWindow:req.body?.scheduledWindow},catalog,ordersRepository.getAllOrders().filter(o=>o.id!==order.id),order);
    if(quote.assignedStoreId!==order.storeId)return res.status(409).json({error:'La revisión no puede cambiar la sede asignada.'});
    res.json(quote);
  }
  function confirmPendingDelivery(req:Request,res:Response,order:Order|undefined,actor:ReviewActor,mapOrder?:(order:Order)=>unknown) {
    if(!order)return res.status(404).json({error:'Solicitud no encontrada.'});
    const input=req.body || {};
    if(order.deliveryReview?.status==='CONFIRMED' && typeof input.confirmationToken==='string' && order.deliveryReview.confirmationToken===input.confirmationToken)return res.json(mapOrder?mapOrder(order):presentStaffOrder(order));
    if(order.deliveryReview?.status!=='PENDING' || order.fulfillmentStatus!=='PENDIENTE_CONFIRMACION')return res.status(409).json({error:'La solicitud ya no está pendiente.'});
    const reference=typeof input.customerAgreementReference==='string'?input.customerAgreementReference.trim():'';
    if(input.customerAccepted!==true || reference.length<8 || reference.length>500)return res.status(400).json({error:'Registra la referencia de la aceptación del cliente al costo, modalidad y horario propuestos; no incluyas secretos.'});
    if(!['TURBO','TURBO_DIVIDIDO','PROGRAMADO'].includes(input.deliveryMode))return res.status(400).json({error:'Selecciona la modalidad cotizada.'});
    req.headers['idempotency-key']=order.creationRequestId;
    req.body={items:order.items,customer:order.customer,deliveryAddress:order.deliveryAddress,paymentMethod:'CASH_ON_DELIVERY',tip:0,deliveryMode:input.deliveryMode,scheduledWindow:input.scheduledWindow,confirmationToken:input.confirmationToken,customerAgreementReference:reference};
    (req as any).customerAccountId=order.customerAccountId;
    return createPurchase(req,res,{order,actor,catalog:reviewCatalog(order),mapOrder});
  }
  app.post('/api/v1/admin/orders/:orderId/delivery-review/quote',requireAdminAuth,(req,res)=>{
    quotePendingDelivery(req,res,ordersRepository.getOrderById(req.params.orderId));
  });
  app.post('/api/v1/admin/orders/:orderId/delivery-review/confirm',requireAdminAuth,(req,res)=>{
    const {userId,name}=(req as any).adminSession;
    confirmPendingDelivery(req,res,ordersRepository.getOrderById(req.params.orderId),{id:userId,name,role:'ADMINISTRADOR'});
  });
  const updatePreparation = (res: Response, order: Order, actor: ReviewActor,
    target: 'EN_ALISTAMIENTO' | 'LISTO_PARA_DESPACHO', current: 'CONFIRMADO' | 'EN_ALISTAMIENTO', reason: string,
    shipmentId: unknown, present: (order: Order) => unknown) => {
    const child = order.isSplitOrder && typeof shipmentId === 'string'
      ? order.childShipments?.find(item => item.shipmentId === shipmentId) : undefined;
    if (shipmentId !== undefined && !child) return res.status(404).json({error:'Entrega no encontrada en este pedido.'});
    if (child && ((child.storeId && child.storeId !== order.storeId) || (child.parentOrderId && child.parentOrderId !== order.id))) {
      return res.status(409).json({error:'La entrega no corresponde al pedido y a la sede seleccionados.'});
    }
    if (order.isSplitOrder && !child) return res.status(409).json({error:'Selecciona la entrega que quieres preparar.'});
    const preparing = child ?? order;
    if (preparing.fulfillmentStatus === target || (target === 'LISTO_PARA_DESPACHO' && preparing.timestamps.prepCompletedAt)) {
      return res.json(present(order));
    }
    if (preparing.fulfillmentStatus !== current) {
      return res.status(409).json({error: target === 'EN_ALISTAMIENTO'
        ? 'Solo se puede iniciar el alistamiento de un pedido confirmado.'
        : 'Inicia el alistamiento antes de marcar el pedido listo para despacho.'});
    }
    const result = ordersRepository.transaction(() => ordersRepository.transitionStatus(order.id, target, actor, {reason, shipmentId: child?.shipmentId}));
    if (!result.success || !result.order) return res.status(result.code || 409).json({error:result.error || 'No se pudo actualizar el alistamiento.'});
    return res.json(present(result.order));
  };
  mountBoltAdmin(app,{
    orderUpdates,
    adminAuth:adminAuthService,
    catalog:catalogOperations,
    photos:catalogRepository,
    uploadPhoto:(dataUrl, filename)=>{
      const upload=saveBase64Image(dataUrl, filename);
      return {url:upload.url, discard:()=>{
        try { fs.rmSync(path.join(catalogUploadDir, upload.filename), { force: true }); }
        catch (error) { console.error('[Catalog] unused image cleanup failed'); }
      }};
    },
    getProducts:currentSalesProducts,
    getStores:activeStores,
    getOrders:()=>ordersRepository.getAllOrders(),
    getDispatchRuns:()=>Object.values(ordersRepository.dispatchState.runs),
    getDispatchRun:id=>ordersRepository.dispatchState.runs[id],
    getOrder:id=>ordersRepository.getOrderById(id),
    quote:quotePendingDelivery,
    confirm:(req,res,order,actor)=>confirmPendingDelivery(req,res,order,{
      id:actor.id,name:actor.name,role:actor.role==='SEDE'?'BODEGA':'ADMINISTRADOR',
    },boltAdminOrder),
    startPreparation:(req,res,order,actor,present)=>updatePreparation(res, order, {
      id:actor.id,name:actor.name,role:actor.role==='SEDE'?'BODEGA':'ADMINISTRADOR',
    }, 'EN_ALISTAMIENTO', 'CONFIRMADO', 'Alistamiento iniciado desde BOLT Admin', req.body?.shipmentId, present),
    readyForDispatch:(req,res,order,actor,present)=>updatePreparation(res, order, {
      id:actor.id,name:actor.name,role:actor.role==='SEDE'?'BODEGA':'ADMINISTRADOR',
    }, 'LISTO_PARA_DESPACHO', 'EN_ALISTAMIENTO', 'Pedido preparado desde BOLT Admin', req.body?.shipmentId, present),
    demo:isDispatchSimulation ? {
      productId:BOLT_ADMIN_DEMO_PRODUCT_ID,
      navigation: process.env.BOLT_DEMO_REVIEW_NAVIGATION ? {
        recovery: process.env.BOLT_DEMO_REVIEW_NAVIGATION === 'recovery',
      } : undefined,
      editCatalog:process.env.BOLT_DEMO_EDIT_CATALOG === '1' || catalogOperations.hasDemoInventory(),
      galleryProductId:demoGalleryProduct?.id,
      completeInventoryDelivery:(id,actor)=>ordersRepository.completeDemoInventoryDelivery(id,actor),
      isOrder:isBoltAdminDemoOrder,
      createOrder:(requestId,requestedMode)=>createBoltAdminDemoOrder({requestId,requestedMode,catalog:currentSalesProducts(),store:stores.find(store=>store.id===BOLT_ADMIN_DEMO_STORE_ID),dispatch:dispatchService}),
      guestToken:order=>dispatchService.guestToken(order),
      startCustomerDispatch: (order, actor) => customerDemoDispatch!.start(order, {
        id: actor.id,
        name: actor.name,
        role: actor.role === 'SEDE' ? 'BODEGA' : 'ADMINISTRADOR',
      }),
    } : undefined,
  });


  // Get orders
  app.get('/api/v1/orders', requireAdminAuth, (req: Request, res: Response) => {
    const { storeId, status } = req.query;
    let list = ordersRepository.getAllOrders();
    if (storeId) list = list.filter(o => o.storeId === storeId);
    if (status) list = list.filter(o => o.fulfillmentStatus === status);
    res.json(list.map(presentStaffOrder));
  });

  // Get specific order
  app.get('/api/v1/orders/:orderId', (req: Request, res: Response) => {
    const order = ordersRepository.getOrderById(req.params.orderId);
    if (!order) return res.status(404).json({ error: 'Pedido no encontrado' });
    res.json(presentForRequester(req, order));
  });

  // Get audit history of an order
  app.get('/api/v1/orders/:orderId/history', requireAdminAuth, (req: Request, res: Response) => {
    const order = ordersRepository.getOrderById(req.params.orderId);
    if (!order) return res.status(404).json({ error: 'Pedido no encontrado' });
    res.json({
      orderId: order.id,
      orderNumber: order.orderNumber,
      status: order.fulfillmentStatus,
      history: staffHistory(order.statusHistory || ordersRepository.getAuditHistory(order.id)),
    });
  });

  function cancelOrderOrShipment(orderId: string, actor: OrderActor, shipmentId?: string, reason?: string) {
    return ordersRepository.transaction(() => {
      const order = ordersRepository.getOrderById(orderId);
      if (!order) return { success: false, code: 404, error: 'Pedido no encontrado.' } as const;
      const runs = Object.values(ordersRepository.dispatchState.runs).filter(run =>
        run.orderId === order.id && (shipmentId === undefined || run.shipmentId === shipmentId));
      if (runs.some(dispatchBlocksCancellation)) {
        return { success: false, code: 409, error: 'Libera la asignación o gestiona la custodia antes de cancelar.' } as const;
      }
      // The catalog projects reservations from the committed order state.
      const result = ordersRepository.transitionStatus(order.id, 'CANCELADO', actor, { shipmentId, reason });
      if (result.success) dispatchService.synchronizeOrders();
      return result;
    });
  }

  // Cancel order (Cliente solo antes de despacho; Bodega con motivo)
  app.post('/api/v1/orders/:orderId/cancel', (req: Request, res: Response) => {
    const { reason, shipmentId } = req.body || {};
    if (shipmentId !== undefined && (typeof shipmentId !== 'string' || !shipmentId.trim())) return res.status(400).json({ error: 'Despacho inválido.' });
    const result = cancelOrderOrShipment(req.params.orderId, extractActor(req), shipmentId, reason || 'Cancelación de pedido solicitada');

    if (!result.success) {
      return res.status(result.code || 400).json({ error: result.error });
    }

    res.json({ message: 'Pedido cancelado exitosamente', order: presentForRequester(req, result.order!) });
  });

  // Prescription submissions and reviews use the same durable order record.
  const prescriptionCanBeUpdated = (order: Order) =>
    !['REPARTIDOR_ASIGNADO', 'EN_CAMINO', 'ENTREGADO', 'CANCELADO'].includes(order.fulfillmentStatus) &&
    !order.childShipments?.some(shipment =>
      ['REPARTIDOR_ASIGNADO', 'EN_CAMINO', 'ENTREGADO'].includes(shipment.fulfillmentStatus));

  app.post('/api/v1/orders/:orderId/prescription', (req: Request, res: Response) => {
    const order = ordersRepository.getOrderById(req.params.orderId);
    if (!order) return res.status(404).json({ error: 'Pedido no encontrado.' });
    if (!order.items.some(item => item.requiresPrescription)) return res.status(409).json({ error: 'El pedido no requiere fórmula.' });
    if (!prescriptionCanBeUpdated(order) || order.prescriptionReview?.status === 'APROBADA') {
      return res.status(409).json({ error: 'La fórmula de este pedido ya fue aprobada o el despacho está en curso.' });
    }
    const { documentUrl, documentName, vetName, vetLicense } = req.body || {};
    const url = typeof documentUrl === 'string' && documentUrl.length <= 2048 ? URL.parse(documentUrl) : null;
    if (url?.protocol !== 'https:' || url.username || url.password ||
        typeof documentName !== 'string' || !documentName.trim() || documentName.length > 180) {
      return res.status(400).json({ error: 'Proporciona el nombre y un enlace HTTPS válido para la fórmula.' });
    }
    const result = ordersRepository.updatePrescriptionReview(order.id, {
      status: 'PENDIENTE_REVISION',
      documentUrl: url.href,
      documentName: documentName.trim(),
      uploadedAt: new Date().toISOString(),
      vetName: typeof vetName === 'string' ? vetName.trim().slice(0, 180) : undefined,
      vetLicense: typeof vetLicense === 'string' ? vetLicense.trim().slice(0, 100) : undefined,
      reviewedBy: undefined,
      reviewedAt: undefined,
      reviewNotes: undefined,
    });
    if (!result.success) return res.status(result.code).json({error:result.error});
    res.json({ message: 'Fórmula veterinaria enviada a revisión', order: presentForRequester(req, result.order!) });
  });

  app.get('/api/v1/orders/:orderId/events', (req, res) => {
    const order = ordersRepository.getOrderById(req.params.orderId);
    if (!order) return res.status(404).json({ error: 'Pedido no encontrado' });
    orderUpdates.stream(res, change => change.order.id === order.id, () => {
      if (!ordersRepository.getOrderById(order.id)) return false;
      if (selectedStaffOrder(req)) return !!adminAuthService.verifySession(staffToken(req));
      return authorizeGuestOrder(req, order.id, dispatchService) ||
        !!adminAuthService.verifySession(staffToken(req)) ||
        customerAccounts.authorizeOrder(req, order.id, { freshSession: true });
    });
  });

  // Order access is enforced by mountOrderAccess before serving the tracking snapshot.
  app.get('/api/v1/orders/:orderId/tracking', (req: Request, res: Response) => {
    const order = ordersRepository.getOrderById(req.params.orderId);
    if (!order) return res.status(404).json({ error: 'Pedido no encontrado' });

    const shipmentId = req.query.shipmentId;
    if (shipmentId !== undefined && (typeof shipmentId !== 'string' || !shipmentId)) {
      return res.status(400).json({ error: 'Identificador de despacho inválido' });
    }
    const child = shipmentId ? order.childShipments?.find(shipment => shipment.shipmentId === shipmentId) : undefined;
    if (shipmentId && !child) return res.status(404).json({ error: 'Despacho no encontrado' });

    const assignmentId = (child || order).assignmentId;
    const state = ordersRepository.dispatchState;
    const telemetryHistory = (order.isSplitOrder || order.childShipments?.length) && !child ? [] :
      ordersRepository.getTelemetryHistory(order.id, child?.shipmentId, CUSTOMER_TRACKING_TRAIL_POINTS);
    const tracking = buildCustomerTracking({
      order,
      child,
      store: stores.find(store => store.id === order.storeId),
      run: assignmentId && Object.hasOwn(state.runs, assignmentId) ? state.runs[assignmentId] : undefined,
      telemetry: telemetryHistory.at(-1),
      telemetryHistory,
      getCargoLocation: (orderId, selectedShipmentId) => dispatchService.getCargoLocation(orderId, selectedShipmentId),
      maxAgeSeconds: state.config.locationMaxAgeSeconds,
      simulation: isDispatchSimulation,
    });
    res.set('Cache-Control', 'private, no-store');
    const simulationStart = req.query.simulationStartedAt;
    if (typeof simulationStart === 'string' && /^\d{13}$/.test(simulationStart) && !child && hasDemoTrackingApproval(order)) {
      return res.json(projectApprovedDemoTracking(tracking, Number(simulationStart), Date.parse(tracking.timing.serverTime)));
    }
    res.json({
      ...tracking,
      secretDeliveryCode: (req as any).adminSession ? undefined : tracking.secretDeliveryCode,
      dispatches: dispatchService.customerDispatches(order.id),
      dispatchStatusMessage: dispatchService.customerMessage(order.id),
    });
  });

  // GPS Telemetry History (breadcrumbs for audit and live route rendering)
  app.get('/api/v1/orders/:orderId/telemetry/history', requireAdminAuth, (req: Request, res: Response) => {
    const order = ordersRepository.getOrderById(req.params.orderId);
    if (!order) return res.status(404).json({ error: 'Pedido no encontrado' });

    const shipmentId = req.query.shipmentId ? String(req.query.shipmentId) : undefined;
    const history = ordersRepository.getTelemetryHistory(order.id, shipmentId).map(staffTelemetry);

    res.json({
      orderId: order.id,
      shipmentId,
      pointsCount: history.length,
      history,
    });
  });

  // Verify delivery with customer secret code (supports entire order or individual child shipment)
  app.post('/api/v1/orders/:orderId/verify-delivery', (_req,res)=>res.status(409).json({error:'Confirma la entrega desde la asignación autenticada de BOLT Conductor.'}));

  // ==========================================
  // BOLT CONDUCTOR ANDROID SHARED CONTRACT ROUTES
  // ==========================================

  // ==========================================
  // OPERATIONS DASHBOARD ROUTES
  // ==========================================

  app.post('/api/v1/operations/orders/:orderId/status', (req: Request, res: Response) => {
    const { status, shipmentId, reason, deliveryCode, notes } = req.body || {};
    if (!status) {
      return res.status(400).json({ error: 'Se requiere especificar el parámetro status' });
    }

    if(['REPARTIDOR_ASIGNADO','EN_CAMINO','ENTREGADO'].includes(status))return res.status(409).json({error:'Usa el flujo autenticado del despacho para asignar, recoger o entregar.'});
    if (shipmentId !== undefined && (typeof shipmentId !== 'string' || !shipmentId.trim())) return res.status(400).json({ error: 'Despacho inválido.' });
    const actor = extractActor(req, 'BODEGA');
    const result = status === 'CANCELADO'
      ? cancelOrderOrShipment(req.params.orderId, actor, shipmentId, reason)
      : ordersRepository.transitionStatus(req.params.orderId, status, actor, {
        shipmentId, reason, deliveryCode, catalogProducts: currentSalesProducts(), notes,
      });

    if (!result.success) {
      return res.status(result.code || 400).json({ error: result.error });
    }

    res.json({
      message: `Estado actualizado exitosamente a ${status}`,
      order: presentStaffOrder(result.order!),
      childShipment: result.childShipment && staffShipment(result.childShipment),
    });
  });

  app.post('/api/v1/operations/orders/:orderId/prescription/review', (req: Request, res: Response) => {
    const order = ordersRepository.getOrderById(req.params.orderId);
    if (!order) return res.status(404).json({ error: 'Pedido no encontrado.' });
    if (!order.items.some(item => item.requiresPrescription) || !prescriptionCanBeUpdated(order)) {
      return res.status(409).json({ error: 'El pedido no tiene una fórmula que se pueda revisar en este estado.' });
    }
    const { status, reviewNotes } = req.body || {};
    if (!['APROBADA', 'RECHAZADA'].includes(status) || (reviewNotes !== undefined && typeof reviewNotes !== 'string')) {
      return res.status(400).json({ error: 'Indica un resultado de revisión válido.' });
    }
    const notes = reviewNotes?.trim();
    if (status === 'APROBADA' && !order.prescriptionReview?.documentUrl && !notes) {
      return res.status(400).json({ error: 'Adjunta la fórmula o registra la evidencia que revisaste.' });
    }
    const actor = extractActor(req);
    const result = ordersRepository.updatePrescriptionReview(order.id, {
      status, reviewNotes: notes?.slice(0, 1000),
      reviewedBy: actor.name || actor.id, reviewedAt: new Date().toISOString(),
    });
    if (!result.success) return res.status(result.code).json({error:result.error});
    res.json({ message: 'Revisión farmacéutica registrada', order: presentForRequester(req, result.order!) });
  });

  app.post('/api/v1/operations/orders/:orderId/assign-driver', async (req,res)=>{
    const order=ordersRepository.getOrderById(req.params.orderId);
    const target=req.body.shipmentId?order?.childShipments?.find(s=>s.shipmentId===req.body.shipmentId):order;
    if(!order||!target)return res.status(404).json({error:'Despacho no encontrado'});
    if(!ordersRepository.dispatchState.runs[target.assignmentId!])return res.status(409).json({error:'Registra y reconcilia la operación histórica antes de asignar.'});
    try{await dispatchService.search(target.assignmentId!,extractActor(req).id);return res.json({message:'Búsqueda iniciada; la asignación requiere aceptación.',dispatches:dispatchService.customerDispatches(order.id)})}catch{return res.status(409).json({error:'No se pudo iniciar la búsqueda'})}
  });

  // Confirm physical return of cancelled dispatched order
  app.post('/api/v1/operations/orders/:orderId/confirm-physical-return', (req: Request, res: Response) => {
    const { inspectorName, notes } = req.body;
    const result = ordersRepository.confirmPhysicalReturn(
      req.params.orderId,
      inspectorName || 'Supervisor de Bodega Kennedy',
      currentSalesProducts(),
      notes,
      req.body.shipmentId
    );

    if (!result.success) {
      return res.status(400).json({ error: result.error });
    }

    res.json({
      message: 'Devolución física confirmada. Inventario reingresado a disponible.',
      order: presentStaffOrder(result.order!),
    });
  });

  // Integrations status
  mountWompiLookup(app, requireAdminAuth, id => ordersRepository.getOrderById(id));
  app.get('/api/v1/integrations/status', requireAdminAuth, (_req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store').json({
      shopifyOlfato: { name: 'Shopify / Olfato', status: 'Lectura de catálogo; sincronización automática desactivada' },
      siigoNube: { name: 'Siigo Nube', status: 'Pendiente de integración' },
      wompi: { name: 'Wompi Colombia', status: 'Pagos en línea desactivados' },
      whatsappBot: { name: 'WhatsApp Business', status: 'Pendiente de integración' },
    });
  });

  // Verify and calibrate warehouse dispatch entrance
  app.post('/api/v1/stores/:id/verify-entrance', requireAdminAuth, (req: Request, res: Response) => {
    const store = activeStores().find(s => s.id === req.params.id);
    if (!store) return res.status(404).json({ error: 'Bodega no encontrada' });

    const { lat, lng } = req.body?.coordinates ?? {};
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      return res.status(400).json({ error: 'Coordenadas de entrada inválidas' });
    }

    const verifiedCoords = {
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
    };

    store.verifiedEntrance = verifiedCoords;
    store.coordinates = verifiedCoords; // Actualizar origen operacional de rutas
    store.verificationStatus = 'VERIFIED';
    store.verifiedAt = new Date().toISOString();
    store.verifiedBy = (req as any).adminSession.name;

    res.json({
      message: `Entrada física de cargue verificada para ${store.name}`,
      store,
    });
  });

  // Shopify sync state & triggers
  app.get('/api/v1/shopify/status', requireAdminAuth, (_req: Request, res: Response) => {
    const status = shopifyService.getState();
    const ids = new Set(activeStores().map(store => store.id));
    res.json({
      ...status,
      activeWarehousesCount: ids.size,
      locations: status.locations.filter(location => ids.has(location.storeId)),
      inventoryItems: status.inventoryItems.map(item => ({
        ...item,
        quantitiesByLocation: Object.fromEntries(Object.entries(item.quantitiesByLocation).filter(([id]) => ids.has(id))),
      })),
    });
  });

  app.post('/api/v1/shopify/sync', requireAdminAuth, (_req,res)=>res.status(409).json({error:'Sincronización automática desactivada. Usa un lote explícito de lectura de precios.'}));
  app.post('/api/v1/shopify/webhook', requireAdminAuth, (_req,res)=>res.status(409).json({error:'Sincronización automática desactivada. Usa un lote explícito de lectura de precios.'}));
  app.post('/api/v1/shopify/simulate-webhook', requireAdminAuth, (_req,res)=>res.status(409).json({error:'Sincronización automática desactivada. Usa un lote explícito de lectura de precios.'}));

  app.get('/api/v1/auth/status', (req: Request, res: Response) => {
    const token = staffToken(req);
    const session = adminAuthService.verifySession(token);
    const setupState = adminAuthService.setupState();
    res.json({
      setupState,
      isSetupRequired: setupState === 'open',
      isAuthenticated: !!session,
      user: session ? { id: session.userId, email: session.email, name: session.name, role: session.role, ...(session.rotationRecommended && { rotationRecommended: true }) } : null,
    });
  });

  app.post('/api/v1/auth/setup-admin', (req: Request, res: Response) => {
    const expected = process.env.BOLT_ADMIN_SETUP_TOKEN;
    const supplied = req.get('X-Bolt-Admin-Setup-Token');
    if (!expected || expected.trim().length < 32 || !supplied || !crypto.timingSafeEqual(
      crypto.createHash('sha256').update(expected).digest(),
      crypto.createHash('sha256').update(supplied).digest(),
    )) {
      return res.status(403).json({ error: 'Se requiere autorización para configurar el administrador inicial.' });
    }
    const { email, password, name } = req.body || {};
    if (typeof email !== 'string' || typeof password !== 'string' || typeof name !== 'string') {
      return res.status(400).json({ error: 'Proporciona correo, contraseña y nombre.' });
    }
    const result = adminAuthService.setupMasterAdmin({ email, password, name });
    if (!result.success) {
      return res.status(result.status ?? 400).json({ error: result.error, ...(result.status === 503 && { code: 'ADMIN_RECOVERY_REQUIRED' }) });
    }
    if (result.mfa) return res.status(202).json({ mfa: result.mfa });
    res.status(201).json({
      message: 'Administrador principal configurado exitosamente.',
      ...staffSessionResponse(req, res, result.token!, old => adminAuthService.logout(old)),
      user: { id: result.user!.id, email: result.user!.email, name: result.user!.name, role: result.user!.role },
    });
  });

  app.post('/api/v1/auth/login', async (req: Request, res: Response, next: NextFunction) => {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password.trim()) {
      return res.status(400).json({ error: 'Proporciona correo y contraseña.' });
    }
    if (adminAuthService.setupState() === 'recovery-required') {
      return res.status(503).json({ code: 'ADMIN_RECOVERY_REQUIRED', error: 'La instalación administrativa requiere recuperación autorizada.' });
    }
    let result;
    try {
      result = await adminAuthService.loginForRequest(email, password, req.ip || req.socket.remoteAddress || 'unknown');
    } catch (error) { return next(error); }
    if (!result.success) {
      return res.status(result.status ?? 401).json({ error: result.error });
    }
    if (result.mfa) return res.status(202).json({ mfa: result.mfa });
    res.json({
      message: 'Inicio de sesión administrativo exitoso.',
      ...staffSessionResponse(req, res, result.token!, old => adminAuthService.logout(old)),
      user: result.user,
    });
  });

  // Provision individual staff identities through a real coordination session.
  app.post('/api/v1/admin/store-operators', requireAdminAuth, recentStaffFactor('manage_staff'), (req, res) => {
    const { email, name, password, storeId } = req.body ?? {};
    if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
        typeof name !== 'string' || !name.trim() || name.length > 120 ||
        typeof password !== 'string' || password.trim().length < 12 || password.length > 256 ||
        !activeStores().some(store => store.id === storeId)) {
      return res.status(400).json({ error: 'Indica correo, nombre, contraseña de al menos 12 caracteres y una sede activa.' });
    }
    const operator = adminAuthService.createStoreOperator(email, name, password, storeId);
    if (!operator) return res.status(409).json({ error: 'Ya existe una cuenta con este correo.' });
    res.status(201).json(operator);
  });

  app.delete('/api/v1/admin/store-operators/:id', requireAdminAuth, recentStaffFactor('manage_staff'), (req, res) => {
    if (!adminAuthService.revokeStoreOperator(req.params.id)) return res.status(404).json({ error: 'Operador no encontrado.' });
    res.status(204).end();
  });

  app.get('/api/v1/auth/me', requireAdminAuth, (req: Request, res: Response) => {
    const session = (req as any).adminSession;
    const { userId, name, email, role, createdAt, expiresAt } = session;
    res.json({ user: { userId, name, email, role, createdAt, expiresAt } });
  });

  if (firstPartySessionsEnabled()) app.post('/api/v1/auth/activity', (req, res) => {
    const token = staffToken(req);
    if (!adminAuthService.verifyStaffSession(token, true)) {
      return res.status(401).json({ error: 'Inicia sesión de nuevo en BOLT Admin.' });
    }
    res.status(204).end();
  });

  app.post('/api/v1/auth/logout', (req: Request, res: Response) => {
    const token = staffToken(req);
    if (token) adminAuthService.logout(token);
    if (firstPartySessionsEnabled()) clearSessionCookie(res, 'staff');
    res.json({ message: 'Sesión cerrada correctamente.' });
  });

  // ==========================================
  // RUTAS DE GESTIÓN DE CATÁLOGO (PROTEGIDAS POR TOKEN)
  // ==========================================

  app.get('/api/v1/admin/transport', requireAdminAuth, (_req,res)=>res.json({...transportRepository.read(),drivers:ordersRepository.getAllDrivers(),stores:activeStores(),scheduledSlots:generateScheduledSlots(new Date())}));
  app.put('/api/v1/admin/transport', requireAdminAuth, recentStaffFactor('edit_transport_rates'), (req,res)=>{
    try {res.json(transportRepository.update(req.body.config,req.body.revision,(req as any).adminSession,ordersRepository.getAllDrivers(),stores));}
    catch(error:any) {res.status(409).json({error:error.message});}
  });
  app.put('/api/v1/admin/catalog/transport', requireAdminAuth, (req,res)=>{
    const {productId,variantId,transport,previous}=req.body;
    if(!validateTransportAttributes(transport)) return res.status(400).json({error:'Completa peso en gramos, embalaje y dimensiones positivas; confirma los indicadores de transporte.'});
    const p=catalogRepository.getAllProducts(true).find(p=>p.id===productId);
    if(!p) return res.status(404).json({error:'Producto no encontrado.'});
    const variant=p.presentaciones?.find(v=>v.varianteId===variantId);
    if(p.presentaciones?.length && !variant) return res.status(400).json({error:'Selecciona la presentación exacta.'});
    if(JSON.stringify(previous || null)!==JSON.stringify((variant?variant.transport:p.transport) || null)) return res.status(409).json({error:'Los atributos cambiaron. Recarga antes de guardar.'});
    const update=variant ? {presentaciones:p.presentaciones!.map(v=>v===variant?{...v,transport}:v)} : {transport,weightKg:transport.weightGrams/1000};
    const result=catalogRepository.updateProduct(productId,update,(req as any).adminSession);
    if(!result.success) return res.status(400).json({error:result.error});
    res.json({product:result.product});
  });

  // Read-only administrative view. Configuration changes require a reviewed repository change.
  app.get('/api/v1/admin/coverage', requireAdminAuth, (_req,res)=>res.json({
    municipalities:COVERAGE_MUNICIPALITIES.map(m=>({...m,scheduledServiceReady:scheduledServiceReady(m.scheduledService)})),
    configurationSource:'src/data/coverageConfig.ts',
  }));

  app.get('/api/v1/admin/catalog', requireAdminAuth, (req: Request, res: Response) => {
    const { q, category, status } = req.query;
    let all = catalogOperations.getProducts().filter(p=>!isDispatchSimulation || p.id!==BOLT_ADMIN_DEMO_PRODUCT_ID && p.id!==cashDemoSku);

    if (status && status !== 'TODOS') {
      all = all.filter(p => (p.status || 'ACTIVE') === status);
    }
    if (category && category !== 'Todo') {
      all = all.filter(p => p.category === category);
    }
    if (q) {
      const query = String(q).toLowerCase();
      all = all.filter(p =>
        p.name.toLowerCase().includes(query) ||
        p.brand.toLowerCase().includes(query) ||
        p.sku.toLowerCase().includes(query)
      );
    }

    res.json(all);
  });

  app.post('/api/v1/admin/catalog/products', requireAdminAuth, recentStaffFactor('create_catalog_product'), (req: Request, res: Response) => {
    const session = (req as any).adminSession;
    const result = catalogRepository.createProduct(req.body, {
      email: session.email,
      name: session.name,
    });
    if (!result.success) {
      return res.status(400).json({ error: result.error });
    }
    res.status(201).json({
      message: 'Producto creado exitosamente.',
      product: result.product,
    });
  });

  app.put('/api/v1/admin/catalog/products/:id', requireAdminAuth, recentStaffFactor('edit_catalog_product'), (req: Request, res: Response) => {
    const session = (req as any).adminSession;
    const current=catalogOperations.getProducts().find(p=>p.id===req.params.id);
    const metadata={...req.body};
    for(const field of ['price','stockByStore','reservedStockByStore','presentaciones','commerceRevision']) {
      if(metadata[field]!==undefined && JSON.stringify(metadata[field])!==JSON.stringify((current as any)?.[field])) return res.status(409).json({error:'Edita precio, existencias y presentación desde Precio/Stock por variante; recarga si los datos cambiaron.'});
      delete metadata[field];
    }
    const result = catalogRepository.updateProduct(req.params.id, metadata, {
      email: session.email,
      name: session.name,
    });
    if (!result.success) {
      return res.status(400).json({ error: result.error });
    }
    res.json({
      message: 'Producto actualizado exitosamente.',
      product: result.product,
    });
  });

  app.patch('/api/v1/admin/catalog/products/:id/status', requireAdminAuth, (req: Request, res: Response) => {
    const session = (req as any).adminSession;
    const result = catalogRepository.toggleProductStatus(req.params.id, {
      email: session.email,
      name: session.name,
    });
    if (!result.success) {
      return res.status(400).json({ error: result.error });
    }
    res.json({
      message: `Estado del producto actualizado a ${result.newStatus}.`,
      product: result.product,
      newStatus: result.newStatus,
    });
  });

  app.patch('/api/v1/admin/catalog/products/:id/pricing-stock', requireAdminAuth, recentStaffFactor('edit_catalog_price'), (req,res)=>{
    try {const product=catalogOperations.edit(req.params.id,req.body,(req as any).adminSession);res.json({product});}
    catch(error:any){res.status(409).json({error:error.message});}
  });
  app.get('/api/v1/admin/catalog/batches',requireAdminAuth,(_req,res)=>res.json(catalogOperations.listBatches()));
  app.get('/api/v1/admin/catalog/batches/:id',requireAdminAuth,(req,res)=>{
    try{res.json(catalogOperations.getBatch(req.params.id));}catch(e:any){res.status(404).json({error:e.message});}
  });
  app.post('/api/v1/admin/catalog/batches',requireAdminAuth,(req,res)=>{
    try{res.json(catalogOperations.prepare(req.body.id,req.body.source,(req as any).adminSession,req.body.inventoryDelta??6));}catch(e:any){res.status(400).json({error:e.message});}
  });
  app.post('/api/v1/admin/catalog/inventory-batches',requireAdminAuth,(req,res)=>{
    try{res.json(catalogOperations.prepareInventory(req.body.id,req.body.delta,(req as any).adminSession,req.body.reason));}catch(e:any){res.status(400).json({error:e.message});}
  });
  app.post('/api/v1/admin/catalog/batches/:id/apply',requireAdminAuth, recentStaffFactor('apply_catalog_batch'),(req,res)=>{
    try{res.json(catalogOperations.apply(req.params.id,(req as any).adminSession,req.body.limit));}catch(e:any){res.status(409).json({error:e.message});}
  });
  app.post('/api/v1/admin/catalog/batches/:id/reverse',requireAdminAuth, recentStaffFactor('reverse_catalog_batch'),(req,res)=>{
    try{res.json(catalogOperations.reverse(req.params.id,(req as any).adminSession));}catch(e:any){res.status(409).json({error:e.message});}
  });

  app.post('/api/v1/admin/catalog/images/apply', requireAdminAuth, (req,res)=>{
    try {
      const result=catalogRepository.applyImagePatches(req.body.patches,(req as any).adminSession);
      res.json(result);
    }catch(error:any){res.status(409).json({error:error.message});}
  });

  app.post('/api/v1/admin/catalog/upload-image', requireAdminAuth, (req: Request, res: Response) => {
    const { dataUrl, filename } = req.body || {};
    if (!dataUrl) {
      return res.status(400).json({ error: 'Se requiere el parámetro dataUrl con la imagen en base64.' });
    }
    try {
      const uploadResult = saveBase64Image(dataUrl, filename);
      res.status(201).json({
        message: 'Imagen subida y validada exitosamente.',
        ...uploadResult,
      });
    } catch (err: any) {
      res.status(400).json({ error: err.message || 'Error al procesar la imagen.' });
    }
  });

  app.get('/api/v1/admin/catalog/audit', requireAdminAuth, (req: Request, res: Response) => {
    const { productId } = req.query;
    const logs = [...catalogRepository.getAuditLog(productId ? String(productId) : undefined),...catalogOperations.getAuditLog().filter(a=>!productId||a.productId===productId)].sort((a,b)=>String(b.timestamp||b.at).localeCompare(String(a.timestamp||a.at)));
    res.json(logs);
  });

  // ==========================================
  // FRONTEND MOUNTING (VITE IN DEV / STATIC IN PROD)
  // ==========================================

  app.use('/api', (_req, res) => res.status(404).json({
    code: 'API_NOT_FOUND', error: 'Esta operación de la API no existe.', requestId: res.locals.requestId,
  }));
  app.use('/api', (error: any, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(error);
    if (sendStaffMfaError(error, res)) return;
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 500 ? error.status : 500;
    const code = status === 413 ? 'BODY_TOO_LARGE' : status === 400 ? 'INVALID_REQUEST' : status >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_REJECTED';
    res.status(status).set('Cache-Control', 'no-store').json({
      code, error: status >= 500 ? 'No se pudo completar la solicitud.' : 'Revisa los datos de la solicitud.', requestId: res.locals.requestId,
    });
  });

  // The old URLs remain entry links for the new Admin. API routes are unchanged.
  app.get(['/admin', '/operacion'], (req, res) => {
    res.redirect(302, adminEntry(new URL(req.originalUrl, 'http://localhost')) ?? adminEntryPath);
  });

  app.get('/admin/nuevo', (req, res, next) => {
    if (req.path !== '/admin/nuevo') return next();
    res.redirect(308, adminEntry(new URL(req.originalUrl, 'http://localhost')) ?? adminEntryPath);
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const dist = path.join(__dirname, 'dist');
    const unavailableAsset = (_req: Request, res: Response) => res.status(404).set('Cache-Control', privateResponse).end();
    app.use('/.vite', unavailableAsset);
    app.use(express.static(dist, { setHeaders: staticCacheHeaders(dist) }));
    app.use(['/assets', '/uploads', '/icons'], unavailableAsset);
    app.get('*', (_req: Request, res: Response) => {
      if (!res.hasHeader('Cache-Control')) res.set('Cache-Control', revalidate);
      res.sendFile(path.join(dist, 'index.html'));
    });
  }

  const stopStageWebhook = stageWebhook && startDispatchStageWebhook(ordersRepository, stageWebhook);
  const server = app.listen(PORT, isDispatchSimulation || process.env.BOLT_BIND_LOOPBACK_ONLY === '1' ? '127.0.0.1' : '0.0.0.0', () => {
    console.log(`Bolt Pets Authoritative Full-Stack Server running on port ${PORT}`);
  });
  if (stopStageWebhook) server.once('close', stopStageWebhook);
  if (deliveryPush) {
    const pushTimer = setInterval(() => void deliveryPush.tick().catch(() => monitoring.workerFailure('dispatch')), 1000);
    pushTimer.unref();
    server.once('close', () => clearInterval(pushTimer));
  }
  return server;
}

// Node resolves module paths through symlinks; argv can retain /var vs /private/var.
if(process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1])===fs.realpathSync(__filename))startServer().catch(err => {
  console.error('[Startup]', startupProblemCode(err));
  process.exitCode=1;
});
