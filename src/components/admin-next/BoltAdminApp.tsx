import {referenceSummary} from '../../lib/variantReference';
import { deliveryLabels as statusLabels, isDeliveryClosed as isClosed, visibleDeliveryStatus } from '../common/fulfillmentLabels';
import { cookieStaffWorkspace } from '../../lib/adminRecentVerification';
import { firstPartySessions } from '../../lib/browserSessionPolicy';
import { useStaffActivity } from '../../hooks/useStaffActivity';
import { isBoltSplitDeployment } from '../../lib/backendRequest';
import { adminRecoveryMessage, adminRotationMessage, adminSignInFailure, adminStatusFailure, type AdminSetupState } from '../../lib/adminAccessStatus';
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowDownRight, ArrowLeft, ArrowRight, ArrowUpRight, Box, Building2, CalendarDays, ChartNoAxesCombined, CheckCircle2, ChevronLeft,
  ChevronRight, CircleAlert, ClipboardList, Clock3, FlaskConical, ImagePlus, LayoutDashboard, LoaderCircle,
  LogOut, PackageSearch, RefreshCw, Search, ShieldCheck, SlidersHorizontal, Store, Truck, Wrench, X, Zap,
} from 'lucide-react';
import type { FulfillmentStatus } from '../../types';
import { formatCOP, formatDateBogota, formatTimeBogota } from '../../lib/formatters';
import { ShipmentTimes } from './AdminShipmentTimes';
import { api } from '../../lib/api';
import { subscribeOrderChanges } from '../../lib/orderUpdatesClient';
import { ProductImage } from '../common/ProductImage';
import { OrderDeliveryTime } from '../customer/OrderDeliveryTime';
import { boltAdmin, readAdminToken, storeAdminToken, type AdminActor, type AdminMfaChallenge, type AdminOrder, type AdminSession, type InventoryAdjustment, type InventoryItem, type InventoryPhotoUpdate, type InventoryScope, type PriceAdjustment, type PriceItem } from './adminClient';
import { AdminMfaLogin, AdminMfaMaintenance, AdminMfaStepUp } from './AdminMfa';
import { DeliveryReviewPanel, deliveryModeLabel } from './DeliveryReviewPanel';
import { InventoryAdjustments } from './InventoryAdjustments';
import { InventoryPhotoEditor } from './InventoryPhotoEditor';
import { formatAdminPrice, PriceEditor } from './PriceManagement';
import { SalesDashboard } from './SalesDashboard';
import { ServiceStatus } from './ServiceStatus';
import { LiveAdminTools, liveOperationTools, type LiveOperationTool } from './LiveAdminTools';
import './boltAdmin.css';
import './adminMfa.css';
const ExpansionPlanner = lazy(() => import('./ExpansionPlanner').then(module => ({ default: module.ExpansionPlanner })));

const tabs = [
  { id: 'home', title: 'Inicio', icon: LayoutDashboard },
  { id: 'turbo', title: 'Turbo', icon: Zap },
  { id: 'scheduled', title: 'Programados', icon: CalendarDays },
  { id: 'dispatch', title: 'Despachos', icon: Truck },
  { id: 'inventory', title: 'Inventario', icon: Box },
  { id: 'sales', title: 'Ventas', icon: ChartNoAxesCombined },
  { id: 'expansion', title: 'Expansión Turbo', icon: Building2 },
  { id: 'tools', title: 'Herramientas', icon: Wrench },
  { id: 'permissions', title: 'Permisos', icon: ShieldCheck },
] as const;
type Tab = typeof tabs[number]['id'] | 'orders';
type AdminLanding = { tab: Tab; storeId?: string; orderRef?: string; tool?: LiveOperationTool };
type OrderTab = 'orders' | 'turbo' | 'scheduled';
type OrderFilters = { search: string; status: string };
type InventoryPage = Awaited<ReturnType<typeof boltAdmin.inventory>>;
type ReceivedOrder = AdminOrder & { receivedAt: number };
type InventoryEditor =
  | { mode: 'stock'; item: InventoryItem | null }
  | { mode: 'price' | 'photo'; item: InventoryItem };

const orderTitles: Record<OrderTab, string> = { orders: 'Todos los pedidos', turbo: 'Pedidos Turbo', scheduled: 'Envíos programados' };
const defaultOrderFilters: OrderFilters = { search: '', status: 'all' };

function landingFromUrl(): AdminLanding {
  const params = new URLSearchParams(window.location.search);
  const view = params.get('view');
  const tool = params.get('tool');
  return {
    tab: view === 'orders' ? view : tabs.find(item => item.id === view)?.id ?? 'home',
    storeId: params.get('sede') || undefined,
    orderRef: params.get('pedido') || undefined,
    tool: liveOperationTools.find(item => item.id === tool)?.id,
  };
}

const isPending = (order: AdminOrder) => order.fulfillmentStatus === 'PENDIENTE_CONFIRMACION';
const orderLabel = (order: AdminOrder) => order.purchaseCode || order.orderNumber || order.id;
const orderMode = (order: AdminOrder) => order.deliveryMode ?? order.deliveryReview?.requestedMode;
const trialTransferLabel = 'Transferencia de prueba · Sin recaudo';

function orderTab(order: AdminOrder): OrderTab {
  const mode = orderMode(order);
  if (mode === 'PROGRAMADO') return 'scheduled';
  if (mode === 'TURBO' || mode === 'TURBO_DIVIDIDO') return 'turbo';
  return 'orders';
}

const roleLabel = (actor: AdminActor) => actor.role === 'COORDINACION' ? 'Coordinación' : 'Operación de sede';
const normalize = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLocaleLowerCase('es');
const errorText = (error: unknown) => error instanceof Error ? error.message : 'No pudimos completar la operación.';
const timeLabel = (date?: string) => date && Number.isFinite(Date.parse(date))
  ? `${formatDateBogota(date)} · ${formatTimeBogota(date)}` : 'Fecha no registrada';
const number = new Intl.NumberFormat('es-CO');
const pickupTime = new Intl.DateTimeFormat('es-CO', {
  timeZone: 'America/Bogota', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});
const sameVariant = (item: PriceItem, other: Pick<PriceItem, 'productId' | 'variantId'>) =>
  item.productId === other.productId && item.variantId === other.variantId;

function DeliverySchedule({ window, showLabel = false }: { window: AdminOrder['scheduledWindow']; showLabel?: boolean }) {
  if (!window) return <>Franja por confirmar</>;
  const date = `${window.date}T12:00:00-05:00`;
  const hours = window.startTime && window.endTime ? `${window.startTime}–${window.endTime}` : window.displayWindow;
  if (!Number.isFinite(Date.parse(date)) || !hours) return <>Franja por confirmar</>;
  return <>{showLabel && 'Entrega · '}{formatDateBogota(date)} · <span className="ba-schedule-hours">{hours}</span></>;
}

function Brand() {
  return <div className="ba-brand"><span className="ba-brand-icon"><Zap size={23} fill="currentColor" aria-hidden="true" /></span><span>BOLT<small>ADMIN</small></span></div>;
}

function Status({ status: fulfillmentStatus, cargoStatus, dispatch }: {
  status: FulfillmentStatus; cargoStatus?: AdminOrder['cargoStatus']; dispatch?: AdminOrder['dispatch'];
}) {
  const status = cargoStatus ?? fulfillmentStatus;
  if (status === 'REPARTIDOR_ASIGNADO' && dispatch?.providerId === 'rappi-cargo' && dispatch.status === 'SEARCHING')
    return <span className="ba-status ba-status-neutral">Buscando repartidor</span>;
  const tone = status === 'PENDIENTE_CONFIRMACION' ? 'warning' : status === 'CON_INCIDENCIA' ? 'danger'
    : status === 'ENTREGADO' || status === 'CONFIRMADO' ? 'success' : 'neutral';
  return <span className={`ba-status ba-status-${tone}`}>{cargoStatus === 'ENTREGADO' ? 'Entregado por Cargo' : statusLabels[status] || status}</span>;
}

function Empty({ icon, title, text }: { icon: ReactNode; title: string; text: string }) {
  return <div className="ba-empty">{icon}<h3>{title}</h3><p>{text}</p></div>;
}

function hasDemoProfiles(session: AdminSession | null) {
  return session?.mode === 'demo' && !session.mfaRequired && session.profiles.length > 0 && !firstPartySessions();
}

export function BoltAdminApp() {
  const [token, setToken] = useState(readAdminToken);
  const [session, setSession] = useState<AdminSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [landing, setLanding] = useState(landingFromUrl);
  const [setupState, setSetupState] = useState<AdminSetupState | null>(null);
  const setupRequired = setupState === 'open';
  const [adminName, setAdminName] = useState('');
  const [setupToken, setSetupToken] = useState('');
  const pendingCookieLogin = useRef(false);
  const [challenge, setChallenge] = useState<AdminMfaChallenge | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setSession(null); setSetupState(null); setError('');
    void boltAdmin.session(token, controller.signal).then(async result => {
      const state = !hasDemoProfiles(result) && !result.actor ? await boltAdmin.authStatus(controller.signal) : null;
      if (controller.signal.aborted) return;
      setSession(result);
      setSetupState(state);
      if (!result.actor) {
        storeAdminToken(null);
        if (pendingCookieLogin.current) setError('Activa las cookies de BOLT y vuelve a ingresar.');
      }
      pendingCookieLogin.current = false;
    }).catch(failure => {
      if (controller.signal.aborted) return;
      const status = adminStatusFailure(failure);
      setSetupState(status.state); setError(status.message);
    });
    return () => controller.abort();
  }, [token, attempt]);

  useStaffActivity(!!session?.actor, () => { setSession(null); setToken(null); setAttempt(n => n + 1); }, session?.actor?.id);

  function enterWorkspace(nextToken: string | undefined, destination: AdminLanding) {
    if (firstPartySessions()) {
      pendingCookieLogin.current = true;
      setLanding(destination); setChallenge(null); setSession(null); setAttempt(n => n + 1);
      return;
    }
    if (!nextToken) throw Error('No pudimos establecer la sesión administrativa.');
    if (session?.actor && token && token !== nextToken) void boltAdmin.logout(token).catch(() => {});
    setLanding(destination); setChallenge(null); setSession(null);
    storeAdminToken(nextToken); setToken(nextToken);
  }

  async function signIn(profileId?: string, destination = landing) {
    if (busy || (!profileId && setupState !== 'closed' && setupState !== 'open')) return;
    setBusy(true); setError('');
    try {
      const next = profileId ? await boltAdmin.demoLogin(profileId)
        : setupRequired ? await boltAdmin.setup(adminName.trim(), email.trim(), password, setupToken.trim())
        : await boltAdmin.login(email.trim(), password);
      setPassword(''); setSetupToken('');
      if ('mfa' in next) { setChallenge(next.mfa); setLanding(destination); }
      else enterWorkspace(next.token, destination);
    } catch (failure) {
      const status = await adminSignInFailure(failure, setupState, boltAdmin.authStatus);
      setSetupState(status.state); setError(status.message);
      if (status.state !== setupState) { setSetupToken(''); setPassword(''); }
    }
    finally { setBusy(false); }
  }

  const signOut = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try { await boltAdmin.logout(token); }
    catch (failure) { setError(errorText(failure)); setBusy(false); return; }
    storeAdminToken(null); setSession(null); setToken(null); setAttempt(n => n + 1); setBusy(false);
  };

  if (session?.actor) return <AdminWorkspace key={`${session.actor.id}:${token}`} session={session} actor={session.actor} token={firstPartySessions() ? cookieStaffWorkspace : token} landing={landing}
    switchProfile={(id, destination) => void signIn(id, destination)} signOut={() => void signOut()} busy={busy} sessionError={error} />;

  return <main className="bolt-admin ba-login">
    <div className="ba-login-content">
      <Brand />
      <h1>Operación por sede</h1>
      {!session && !error && !setupState && <p className="ba-loading" role="status"><LoaderCircle size={18} className="ba-spin" />Comprobando el acceso…</p>}
      {setupState === 'recovery-required' && <p className="ba-error" role="alert"><CircleAlert size={16} aria-hidden="true" />{adminRecoveryMessage}</p>}
      {session && hasDemoProfiles(session) && <>
        <p>Elige un perfil de prueba para consultar pedidos e inventario.</p>
        <div className="ba-profiles">
          {session.profiles.map(profile => <button key={profile.id} className="ba-profile" type="button" disabled={busy}
            onClick={() => void signIn(profile.id)}><span className="ba-symbol">{profile.role === 'COORDINACION' ? <ShieldCheck size={19} /> : <Building2 size={19} />}</span>
            <span><strong>{profile.name}</strong><small>{profile.role === 'COORDINACION' ? 'Todas las sedes' : 'Acceso de sede'}</small></span><ArrowRight size={16} /></button>)}
        </div>
      </>}
      {challenge && <AdminMfaLogin key={challenge.challenge} initial={challenge}
        finish={result => enterWorkspace(result.token, landing)}
        cancel={() => { setChallenge(null); setAttempt(n => n + 1); }} />}
      {!challenge && session && !hasDemoProfiles(session) && (setupRequired || setupState === 'closed') && <form onSubmit={event => { event.preventDefault(); void signIn(); }} className="ba-login-form">
        <p>{setupRequired ? 'Usa el correo autorizado y el código de instalación para crear la primera cuenta.' : 'Ingresa con tu cuenta administrativa.'}</p>
        {setupRequired && <label className="ba-field">Nombre<input autoComplete="name" required value={adminName} onChange={event => setAdminName(event.target.value)} /></label>}
        <label className="ba-field">Correo<input type="email" autoComplete="username" required value={email} onChange={event => setEmail(event.target.value)} /></label>
        <label className="ba-field">Contraseña<input type="password" autoComplete={setupRequired ? 'new-password' : 'current-password'} minLength={setupRequired ? 8 : undefined} required value={password} onChange={event => setPassword(event.target.value)} /></label>
        {setupRequired && <label className="ba-field">Código de instalación<input type="password" autoComplete="off" required value={setupToken} onChange={event => setSetupToken(event.target.value)} /></label>}
        <button className="ba-btn ba-btn-primary" disabled={busy}>{busy ? 'Validando…' : setupRequired ? 'Configurar administrador' : 'Ingresar'}</button>
      </form>}
      {error && <p className="ba-error" role="alert"><CircleAlert size={16} />{error}</p>}
      {((!setupState && error && !hasDemoProfiles(session)) || setupState === 'recovery-required') && <button className="ba-btn ba-btn-secondary" type="button" onClick={() => setAttempt(n => n + 1)}>Volver a comprobar</button>}
      {session?.demoNavigation?.recovery && <a className="ba-text-link" href="/demo/recuperacion-coordinacion">Recuperar acceso a Coordinación</a>}
      {!isBoltSplitDeployment() && <a className="ba-text-link" href={session?.demoNavigation ? '/__demo' : '/'}>
        <ArrowLeft size={15} /> {session?.demoNavigation ? 'Inicio de la demo' : 'BOLT Cliente'}
      </a>}
    </div>
  </main>;
}

function AdminWorkspace({ session, actor, token, landing, switchProfile, signOut, busy, sessionError }: {
  session: AdminSession; actor: AdminActor; token: string | null; landing: AdminLanding; switchProfile: (id: string, destination?: AdminLanding) => void;
  signOut: () => void; busy: boolean; sessionError: string;
}) {
  const isDemo = session.mode === 'demo';
  const [tab, setTab] = useState<Tab>((landing.tab === 'tools' && isDemo) || (landing.tab === 'expansion' && actor.role !== 'COORDINACION') ? 'home' : landing.tab);
  const [dispatchOrderRef, setDispatchOrderRef] = useState(landing.tab === 'dispatch' ? landing.orderRef : undefined);
  const [liveTool, setLiveTool] = useState<LiveOperationTool>(landing.tool ?? 'PEDIDOS');
  const [storeChoice, setStoreChoice] = useState(landing.storeId ?? '');
  const [orders, setOrders] = useState<ReceivedOrder[] | null>(null);
  const [inventoryResult, setInventory] = useState<(InventoryPage & { scope: InventoryScope }) | null>(null);
  const [selectedOrder, setSelectedOrder] = useState('');
  const [inventoryOrder, setInventoryOrder] = useState<{ id: string; tab: OrderTab | 'dispatch' }>();
  const pendingOrderRef = useRef(landing.orderRef);
  const [orderFilters, setOrderFilters] = useState<Partial<Record<OrderTab, OrderFilters>>>({});
  const [inventorySearch, setInventorySearch] = useState('');
  const [inventoryQuery, setInventoryQuery] = useState('');
  const [reviewOnly,setReviewOnly] = useState(false);
  const [inventoryScope, setInventoryScope] = useState<InventoryScope>(actor.canAdjustPrices && session.stores.length === 0 ? 'catalog' : 'store');
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const refreshOrders = useRef<(() => void) | null>(null);
  const [notice, setNotice] = useState('');
  const [ordersError, setOrdersError] = useState('');
  const [inventoryError, setInventoryError] = useState('');
  const [inventoryEditor, setInventoryEditor] = useState<InventoryEditor | null>(landing.tab === 'inventory' ? { mode: 'stock', item: null } : null);
  const [priceSaving, setPriceSaving] = useState(false);

  const store = session.stores.find(item => item.id === storeChoice)
    || session.stores.find(item => item.id === 'HUB_SUBA') || session.stores[0];
  const storeId = store?.id;
  const requestedStoreUnavailable = landing.storeId && !session.stores.some(item => item.id === landing.storeId);
  const activeStore = useRef(storeId);
  activeStore.current = storeId;
  const refresh = () => { refreshOrders.current?.(); setRevision(value => value + 1); };
  const pending = orders?.filter(isPending) ?? [];
  const active = orders?.filter(order => !isPending(order) && !isClosed(order)) ?? [];
  const orderView = tab === 'orders' || tab === 'turbo' || tab === 'scheduled' ? tab : null;
  const orderFiltersForView = orderFilters[orderView ?? 'orders'] ?? defaultOrderFilters;
  const scopedOrders = orderView && orders ? (orderView === 'orders' ? orders : orders.filter(order => orderTab(order) === orderView)) : null;
  const demoCheckoutPath = '/demo/efectivo-suba';
  const demoDispatchOrders = isDemo ? orders?.filter(order => order.dispatch || order.demoCustomerCheckout) : undefined;
  const selectedDemoDispatchOrder = demoDispatchOrders?.find(order => order.id === selectedOrder);
  const showReview = tab === 'inventory' && reviewOnly;
  const inventoryScopeForView = tab === 'inventory' ? inventoryScope : 'store';
  const inventory = inventoryResult?.scope === inventoryScopeForView ? inventoryResult : null;
  const showInventoryAdjustments = inventoryEditor?.mode === 'stock';
  const inventoryPageStart = inventory && inventory.total > 0 ? inventory.offset + 1 : 0;

  useEffect(() => {
    if (!storeId || !token) return;
    const controller = new AbortController();
    let loading = false;
    let refreshRequested = false;
    const load = async () => {
      if (controller.signal.aborted || activeStore.current !== storeId) return;
      if (loading) { refreshRequested = true; return; }
      loading = true;
      try {
        const result = await boltAdmin.orders(token, storeId, controller.signal);
        if (!controller.signal.aborted && activeStore.current === storeId) {
          const receivedAt = performance.now();
          setOrders(result.orders.map(order => ({ ...order, receivedAt })));
          setOrdersError('');
        }
      } catch (failure) {
        if (!controller.signal.aborted && activeStore.current === storeId) setOrdersError(errorText(failure));
      } finally {
        loading = false;
        if (refreshRequested) { refreshRequested = false; void load(); }
      }
    };
    const refreshVisible = () => { if (document.visibilityState === 'visible') void load(); };
    setOrdersError('');
    refreshOrders.current = load;
    void load();
    const stopEvents = subscribeOrderChanges(signal => boltAdmin.orderEvents(token, storeId, signal), refreshVisible);
    const timer = window.setInterval(refreshVisible, 18_000);
    document.addEventListener('visibilitychange', refreshVisible);
    window.addEventListener('online', refreshVisible);
    window.addEventListener('focus', refreshVisible);
    return () => {
      controller.abort();
      stopEvents();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshVisible);
      window.removeEventListener('online', refreshVisible);
      window.removeEventListener('focus', refreshVisible);
      refreshOrders.current = null;
    };
  }, [storeId, token]);

  useEffect(() => {
    if (!pendingOrderRef.current || !orders) return;
    const ref = normalize(pendingOrderRef.current);
    const order = orders.find(item => [item.id, item.purchaseCode, item.orderNumber]
      .some(value => value && normalize(value) === ref));
    if (!order) return;
    pendingOrderRef.current = undefined;
    setSelectedOrder(order.id);
    if (tab !== 'dispatch' && orderView !== 'orders') setTab(orderTab(order));
  }, [orders, orderView, tab]);

  useEffect(() => {
    const timer = window.setTimeout(() => { setInventoryQuery(inventorySearch.trim()); setOffset(0); }, 200);
    return () => window.clearTimeout(timer);
  }, [inventorySearch]);

  useEffect(() => {
    if (!storeId && inventoryScopeForView !== 'catalog') return;
    const controller = new AbortController();
    setInventoryError('');
    void boltAdmin.inventory(token, storeId, inventoryQuery, offset, inventoryScopeForView, controller.signal, showReview).then(result => {
      if (!controller.signal.aborted) setInventory({ ...result, scope: inventoryScopeForView });
    }).catch(failure => { if (!controller.signal.aborted) setInventoryError(errorText(failure)); });
    return () => controller.abort();
  }, [storeId, token, revision, inventoryQuery, offset, inventoryScopeForView, showReview]);

  function changeStore(id: string) {
    activeStore.current = id;
    pendingOrderRef.current = undefined;
    setDispatchOrderRef(undefined);
    setInventoryOrder(undefined);
    setStoreChoice(id); setOrders(null); setInventory(null); setOffset(0);
    setInventoryEditor(current => current?.mode === 'stock' ? { mode: 'stock', item: null } : null);
    setSelectedOrder(''); setNotice('');
  }

  function navigate(next: Tab) {
    pendingOrderRef.current = undefined;
    if (next !== tab) setSelectedOrder('');
    setTab(next);
    if (next !== 'inventory') {
      setInventoryEditor(null);
      setInventoryOrder(undefined);
    }
  }

  function openInventoryAdjustments(item?: InventoryItem) {
    setInventoryEditor({ mode: 'stock', item: item ?? null });
  }

  function closeInventoryEditor() {
    setInventoryEditor(null);
  }

  function changeInventoryScope(scope: InventoryScope) {
    setInventoryScope(scope);
    setOffset(0);
    setInventory(null);
    closeInventoryEditor();
  }

  function changeInventoryPage(next: number) {
    setOffset(next);
    setInventoryEditor(current => current?.mode === 'stock' ? { mode: 'stock', item: null } : null);
  }

  function inventoryAdjusted(updated: InventoryItem) {
    if (updated.storeId !== activeStore.current) return;
    setInventory(page => page && { ...page, items: page.items.map(item => sameVariant(item, updated) ? updated : item) });
    setInventoryEditor(current => current?.mode === 'stock' && current.item && sameVariant(current.item, updated)
      ? { mode: 'stock', item: updated } : current);
    setNotice('Ajuste registrado con su motivo y responsable.');
    refresh();
  }

  async function saveInventoryPrice(adjustment: PriceAdjustment) {
    setPriceSaving(true);
    try {
      const { item } = await boltAdmin.adjustPrice(token, adjustment);
      setInventory(page => page && { ...page, items: page.items.map(row => sameVariant(row, item) ? { ...row, ...item } : row) });
      setInventoryEditor(current => current?.mode === 'price' && sameVariant(current.item, item) ? null : current);
      setNotice(`Precio guardado para ${item.name} · ${item.presentation}.`);
      refresh();
    } finally {
      setPriceSaving(false);
    }
  }

  async function saveInventoryPhoto(update: InventoryPhotoUpdate) {
    await boltAdmin.updateInventoryPhoto(token, update);
    setInventoryEditor(current => current?.mode === 'photo' && sameVariant(current.item, update) ? null : current);
    setNotice(update.target === 'product' ? 'Galería del producto guardada.' : 'Foto de la presentación guardada.');
    refresh();
  }

  function updateOrderFilters(view: OrderTab, changes: Partial<OrderFilters>) {
    setOrderFilters(current => ({ ...current, [view]: { ...(current[view] ?? defaultOrderFilters), ...changes } }));
  }

  function openAllOrders(status = 'all') {
    updateOrderFilters('orders', { search: '', status });
    navigate('orders');
  }

  function viewOrder(order: AdminOrder) {
    const destination = orderView ?? orderTab(order);
    if (!orderView) updateOrderFilters(destination, defaultOrderFilters);
    navigate(destination);
    setSelectedOrder(order.id);
  }

  function openLiveDispatches(orderId?: string) {
    navigate('dispatch');
    setDispatchOrderRef(orderId);
  }

  function openDispatch(order: AdminOrder) {
    if (!isDemo) {
      openLiveDispatches(order.id);
      return;
    }
    navigate('dispatch');
    setSelectedOrder(order.id);
  }

  function openOrderInventory(order: AdminOrder) {
    const item = order.items[0];
    if (!item) return;
    setInventorySearch(item.sku || item.name);
    setInventoryQuery(item.sku || item.name);
    setInventoryScope('store');
    setOffset(0);
    navigate('inventory');
    setInventoryOrder({ id: order.id, tab: tab === 'dispatch' ? tab : orderTab(order) });
  }

  function returnToInventoryOrder() {
    if (!inventoryOrder) return;
    if (inventoryOrder.tab !== 'dispatch') updateOrderFilters(inventoryOrder.tab, defaultOrderFilters);
    navigate(inventoryOrder.tab);
    setSelectedOrder(inventoryOrder.id);
  }

  function demoDispatched(order: AdminOrder) {
    if (order.storeId !== activeStore.current) return;
    const received = { ...order, receivedAt: performance.now() };
    setOrders(previous => previous?.map(item => item.id === order.id ? received : item) ?? [received]);
    setNotice('Recogida simulada. El pedido de prueba está en camino.');
    refresh();
  }

  const query = normalize(orderFiltersForView.search);
  const visibleOrders = scopedOrders?.filter(order => {
    const { status } = orderFiltersForView;
    const matchesStatus = status === 'all' || (status === 'active'
      ? !isPending(order) && !isClosed(order) : visibleDeliveryStatus(order) === status);
    return matchesStatus && (!query || normalize(`${orderLabel(order)} ${order.items.map(item => item.name).join(' ')}`).includes(query));
  });

  const detail = visibleOrders?.find(order => order.id === selectedOrder);
  const demoTrackingPath = detail && isDemo ? trackingPathFor(detail) : undefined;

  return <div className="bolt-admin ba-shell">
    {token && <AdminMfaStepUp token={token} method={session.mfaMethod} onVerified={() => setNotice('Identidad verificada. Puedes volver a guardar el cambio.')} />}
    <aside className="ba-sidebar">
      <Brand />
      <nav aria-label="BOLT Admin">
        {tabs.filter(item => (item.id !== 'tools' || !isDemo) && (item.id !== 'expansion' || actor.role === 'COORDINACION')).map(({ id, title, icon: Icon }) => {
          const count = id === 'turbo' || id === 'scheduled' ? pending.filter(order => orderTab(order) === id).length : 0;
          return <button type="button" key={id} aria-current={tab === id ? 'page' : undefined} onClick={() => navigate(id)}>
            <Icon size={18} strokeWidth={1.8} aria-hidden="true" /><span>{title}</span>
            {count > 0 && <small aria-label={`${number.format(count)} pendientes de confirmar`}>{number.format(count)}</small>}
          </button>;
        })}
      </nav>
      {!isBoltSplitDeployment() && <div className="ba-sidebar-foot"><a href={session.demoNavigation ? '/__demo' : '/'}>
        <ArrowLeft size={16} /> {session.demoNavigation ? 'Inicio de la demo' : 'BOLT Cliente'}
      </a></div>}
    </aside>

    <div className="ba-main">
      <header className="ba-topbar">
        <div className="ba-context"><span>Operación</span><ChevronRight size={14} aria-hidden="true" /><strong>{orderView ? orderTitles[orderView] : tabs.find(item => item.id === tab)?.title}</strong>
          {isDemo && <span className="ba-demo"><FlaskConical size={13} aria-hidden="true" /> Demo</span>}
        </div>
        <div className="ba-top-actions">
          <label className="ba-store-picker"><Building2 size={16} aria-hidden="true" /><span className="ba-sr">Sede activa</span>
            <select value={storeId ?? ''} onChange={event => changeStore(event.target.value)} disabled={session.stores.length < 2}>
              {session.stores.length === 0 && <option value="">Sin sede asignada</option>}
              {session.stores.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
            </select>
          </label>
          <button type="button" className="ba-account" onClick={() => navigate('permissions')} aria-label={`Permisos de ${actor.name}`}>
            <span aria-hidden="true">{actor.name.trim().charAt(0).toUpperCase()}</span><strong>{roleLabel(actor)}</strong>
          </button>
        </div>
      </header>

      <main className="ba-content">
        {notice && <div className="ba-notice" role="status"><CheckCircle2 size={18} /><span>{notice}</span><button className="ba-icon-btn" type="button" aria-label="Cerrar aviso" onClick={() => setNotice('')}><X size={16} /></button></div>}
        {requestedStoreUnavailable && <p className="ba-info"><ShieldCheck size={16} aria-hidden="true" /> La sede del enlace no está asignada a este perfil.</p>}
        {!isDemo && actor.rotationRecommended === true && <p className="ba-info" role="status"><ShieldCheck size={16} aria-hidden="true" />{adminRotationMessage}</p>}
        {sessionError && <p className="ba-error" role="alert"><CircleAlert size={16} />{sessionError}</p>}

        {tab === 'home' && <>
          <section className="ba-hero">
            <div><span className="ba-hero-site"><Store size={15} />{store?.name || 'Sin sede asignada'}</span>
              <h1>Operación de la sede</h1><p>Consulta los pedidos por atender y el inventario disponible.</p></div>
            {isDemo && storeId === 'HUB_SUBA' ? <a className="ba-btn ba-btn-primary" href={demoCheckoutPath} target="_blank" rel="noopener">Probar pedido en BOLT Cliente <ArrowUpRight size={16} /></a>
              : store && <button type="button" className="ba-btn ba-btn-hero" onClick={() => openAllOrders()}>Ver pedidos <ArrowUpRight size={16} /></button>}
          </section>
          {isDemo && <p className="ba-demo-note"><FlaskConical size={16} /> Esta demo usa pedidos e inventario de prueba. No genera cobros.</p>}
          {session.demoNavigation && actor.role === 'COORDINACION' && <a className="ba-btn ba-btn-secondary" href="/__demo/herramientas">
            <FlaskConical size={16} aria-hidden="true" /> Herramientas de prueba
          </a>}
          <div className="ba-metrics">
            <Metric label="Pendientes de confirmar" value={orders && !ordersError ? pending.length : null} icon={<Clock3 size={18} />} tone="amber" onClick={() => openAllOrders('PENDIENTE_CONFIRMACION')} />
            <Metric label="Pedidos en operación" value={orders && !ordersError ? active.length : null} icon={<ClipboardList size={18} />} onClick={() => openAllOrders('active')} />
            <Metric label="Presentaciones registradas" value={inventory && !inventoryError && !inventoryQuery ? inventory.total : null} icon={<Box size={18} />} onClick={() => navigate('inventory')} />
          </div>
          {active.length > 0 && !ordersError && <section className="ba-panel">
            <div className="ba-panel-head"><h2>Pedidos en operación</h2><button type="button" className="ba-btn ba-btn-secondary" onClick={() => openAllOrders('active')}>Ver todos <ArrowRight size={15} /></button></div>
            <OrderRows orders={active.slice(0, 5)} selected="" onSelect={viewOrder} />
          </section>}
          <section className="ba-panel">
            <div className="ba-panel-head"><div><h2>Pendientes de confirmar</h2><p>Solicitudes que necesitan una propuesta de entrega.</p></div><button type="button" className="ba-btn ba-btn-secondary" onClick={() => openAllOrders('PENDIENTE_CONFIRMACION')}>Ver pedidos <ArrowRight size={15} /></button></div>
            {ordersError ? <FetchError message={ordersError} refresh={refresh} /> : pending.length > 0 ? <OrderRows orders={pending.slice(0, 5)} selected="" onSelect={viewOrder} />
              : orders ? <Empty icon={<ClipboardList size={23} />} title="Sin solicitudes pendientes" text="Cuando lleguen solicitudes a esta sede, aparecerán aquí." />
              : <Loading text="Consultando pedidos…" />}
          </section>
          {actor.role === 'COORDINACION' && token && (!isDemo || (firstPartySessions() && session.mfaRequired)) && (
            <ServiceStatus key={actor.id} token={token} demo={isDemo} />
          )}
        </>}

        {orderView && <>
          <PageHeading title={orderTitles[orderView]} text={store?.name || 'Sin sede asignada'}>
            {orderView !== 'orders' && <button type="button" className="ba-btn ba-btn-secondary" onClick={() => openAllOrders()}>Todos los pedidos</button>}
            <button type="button" className="ba-btn ba-btn-secondary" onClick={refresh}><RefreshCw size={16} /> Actualizar</button>
          </PageHeading>
          <div className={`ba-order-layout${detail ? ' ba-order-layout-detail' : ''}`}>
            <section className="ba-panel">
              <div className="ba-filters">
                <SearchBox label="Buscar por pedido o producto" value={orderFiltersForView.search} change={search => updateOrderFilters(orderView, { search })} />
                <label className="ba-field ba-filter-select"><span className="ba-sr">Estado del pedido</span>
                  <select value={orderFiltersForView.status} onChange={event => updateOrderFilters(orderView, { status: event.target.value })}><option value="all">Todos los estados</option><option value="active">En operación</option>
                    {Object.entries(statusLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
              </div>
              {ordersError ? <FetchError message={ordersError} refresh={refresh} /> : !visibleOrders ? <Loading text="Consultando pedidos…" />
                : visibleOrders.length === 0 ? <Empty icon={<ClipboardList size={23} />} title="Sin pedidos en esta vista" text="Prueba otro estado o cambia la búsqueda." />
                : <OrderRows orders={visibleOrders} selected={selectedOrder} onSelect={viewOrder} />}
            </section>
            {detail && <OrderDetail key={detail.id} order={detail} trackingPath={demoTrackingPath} token={token} actor={actor} isDemo={isDemo}
              close={() => setSelectedOrder('')} viewDispatch={() => openDispatch(detail)}
              viewInventory={() => openOrderInventory(detail)} changed={(result, message) => {
                if (result.storeId !== activeStore.current) return;
                const received = { ...result, receivedAt: performance.now() };
                setOrders(prev => prev?.map(item => item.id === result.id ? received : item) ?? [received]);
                const destination = orderTab(result);
                const moved = orderView !== 'orders' && orderView !== destination;
                if (moved) setSelectedOrder(current => current === result.id ? '' : current);
                updateOrderFilters(orderView, { status: 'all' });
                setNotice(moved ? `${message} Encuentra el pedido en ${orderTitles[destination]}.` : message);
                refresh();
              }} />}
          </div>
        </>}

        {tab === 'inventory' && <>
          <PageHeading title="Inventario" text={`${store?.name || 'Sin sede asignada'} · Precios de catálogo y existencias por sede`}>
            {inventoryOrder && <button type="button" className="ba-btn ba-btn-secondary" onClick={returnToInventoryOrder}><ArrowLeft size={16} aria-hidden="true" /> Volver al pedido</button>}
            <button type="button" className="ba-btn ba-btn-secondary" onClick={refresh}><RefreshCw size={16} /> Actualizar</button>
            {storeId && <button type="button" className="ba-btn ba-btn-primary" aria-expanded={showInventoryAdjustments}
              onClick={() => showInventoryAdjustments ? closeInventoryEditor() : openInventoryAdjustments()}>
              <SlidersHorizontal size={17} aria-hidden="true" /> Ajustes de inventario
            </button>}
          </PageHeading>
          <div className={`ba-stock-workspace${inventoryEditor ? ' ba-stock-with-adjustments' : ''}`}>
          {inventoryEditor && <aside className="ba-stock-adjustments">
            {inventoryEditor.mode === 'price' ? <PriceEditor
              key={`${inventoryEditor.item.productId}:${inventoryEditor.item.variantId}:${inventoryEditor.item.revision}`}
              item={inventoryEditor.item} saving={priceSaving} save={saveInventoryPrice} close={closeInventoryEditor}
              refreshPrices={() => { closeInventoryEditor(); refresh(); }} />
            : inventoryEditor.mode === 'photo' ? <InventoryPhotoEditor
              key={`${inventoryEditor.item.productId}:${inventoryEditor.item.variantId}`}
              item={inventoryEditor.item} token={token} save={saveInventoryPhoto} close={closeInventoryEditor} />
            : actor.canAdjustInventory ? <InventoryAdjustments
              item={inventoryEditor.item} storeName={store?.name || ''} token={token} close={closeInventoryEditor} saved={inventoryAdjusted}
              refreshRequested={() => { setInventoryEditor({ mode: 'stock', item: null }); refresh(); }} /> : <section className="ba-panel ba-inventory-access" aria-label="Permisos para ajustar inventario">
              <div className="ba-panel-head"><div><h2>Ajustes de inventario</h2><p>Coordinación administra los precios, las promociones y las existencias.</p></div>
                <button type="button" className="ba-icon-btn" aria-label="Cerrar ajustes de inventario" onClick={closeInventoryEditor}><X size={18} /></button></div>
              {isDemo && <button type="button" className="ba-btn ba-btn-secondary" disabled={busy} onClick={() => switchProfile('coordinacion', { tab: 'inventory', storeId })}>
                <ShieldCheck size={16} aria-hidden="true" /> Entrar como Coordinación
              </button>}
            </section>}
          </aside>}
          <section className="ba-panel ba-inventory-list">
            <div className="ba-filters">
              <label className="ba-field"><span><input type="checkbox" checked={reviewOnly} onChange={event=>{
                setReviewOnly(event.target.checked); setInventory(null); setOffset(0);
              }} /> Solo pendientes de revisión de entrega</span></label>
              <SearchBox label="Buscar por SKU, ID, producto o presentación" value={inventorySearch} change={setInventorySearch} />
              {actor.canAdjustPrices && <label className="ba-field ba-inventory-scope"><span className="ba-sr">Presentaciones visibles</span>
                <select value={inventoryScope} onChange={event => changeInventoryScope(event.target.value === 'catalog' ? 'catalog' : 'store')}>
                  <option value="store" disabled={!storeId}>Presentaciones de la sede</option><option value="catalog">Todo el catálogo</option>
                </select></label>}
            </div>
            {inventoryError ? <FetchError message={inventoryError} refresh={refresh} /> : !inventory ? <Loading text="Consultando inventario…" />
              : inventory.items.length === 0 ? <Empty icon={<PackageSearch size={24} />} title="Sin resultados de inventario" text="Revisa la búsqueda o la sede seleccionada." />
              : <>
                <div className="ba-table-scroll"><table className="ba-table ba-stock"><thead><tr>
                  <th scope="col">Producto / SKU</th><th scope="col">Precio vigente</th><th scope="col">Existencias</th><th scope="col">Reservadas</th><th scope="col">Disponibles</th>
                </tr></thead><tbody>
                  {inventory.items.map(item => {
                    return <tr key={`${item.productId}:${item.variantId}`} data-selected={inventoryEditor?.item && sameVariant(inventoryEditor.item, item) ? 'true' : undefined}>
                      <th scope="row">
                        <div className="ba-inventory-product">
                          <div aria-hidden="true"><ProductImage src={item.image} className="ba-inventory-thumbnail" loading="lazy" /></div>
                          <div className="ba-inventory-product-text">
                            <strong>{item.name}</strong><small>{[item.presentation, item.sku].filter(Boolean).join(' · ')}</small>
                            {item.catalogReference && <>
                              <small>ID de variante {item.variantId.split('/').pop()}</small>
                              <small>{referenceSummary(item.catalogReference)}</small>
                            </>}
                            {item.deliveryReviewRequired && <small>Revisar peso, embalaje o restricciones antes del despacho</small>}
                            {!item.assignedToStore && <small>Sin asignación en esta sede</small>}
                            {item.demoReadOnly && <small>Solo consulta en la demo</small>}
                            {item.status && item.status !== 'ACTIVE' && <small>Inactivo</small>}
                            {item.canEditPhoto && <button type="button" className="ba-btn ba-btn-secondary ba-photo-trigger" disabled={priceSaving}
                              aria-label={`Editar foto de ${[item.name, item.presentation].filter(Boolean).join(', ')}`}
                              aria-expanded={inventoryEditor?.mode === 'photo' && sameVariant(inventoryEditor.item, item)}
                              onClick={() => { setNotice(''); setInventoryEditor({ mode: 'photo', item }); }}>
                              <ImagePlus size={14} aria-hidden="true" /> Editar foto
                            </button>}
                          </div>
                        </div>
                      </th>
                      <InventoryPriceCell item={item} editable={item.canEditPrice} saving={priceSaving}
                        edit={() => { setNotice(''); setInventoryEditor({ mode: 'price', item }); }} />
                      <td>{item.canEditStock ? <button className="ba-stock-editable" type="button" disabled={priceSaving} onClick={() => openInventoryAdjustments(item)}
                        aria-label={`Ajustar existencias de ${item.name}, ${item.presentation}, ${number.format(item.stock)} unidades`}>
                        {number.format(item.stock)}
                      </button> : item.assignedToStore ? number.format(item.stock) : '—'}</td>
                      <td>{item.assignedToStore ? number.format(item.reserved) : '—'}</td>
                      <td>{item.assignedToStore ? <span className={`ba-stock-value ${item.available === 0 ? 'ba-stock-none' : ''}`}>{number.format(item.available)}</span> : '—'}</td>
                    </tr>;
                  })}
                </tbody></table></div>
                <div className="ba-pagination"><span>{number.format(inventoryPageStart)}–{number.format(inventory.offset + inventory.items.length)} de {number.format(inventory.total)}</span><div>
                  <button className="ba-icon-btn" type="button" aria-label="Página anterior" disabled={offset === 0} onClick={() => changeInventoryPage(Math.max(0, offset - inventory.limit))}><ChevronLeft size={18} /></button>
                  <button className="ba-icon-btn" type="button" aria-label="Página siguiente" disabled={inventory.offset + inventory.items.length >= inventory.total} onClick={() => changeInventoryPage(offset + inventory.limit)}><ChevronRight size={18} /></button>
                </div></div>
              </>}
          </section>
          </div>
          {showInventoryAdjustments && actor.canAdjustInventory && storeId && <InventoryHistory key={storeId} storeId={storeId} token={token} revision={revision} />}
        </>}

        {tab === 'dispatch' && (isDemo ? <>
          <PageHeading title="Despachos" text={store?.name || 'Sin sede asignada'}>
            <button type="button" className="ba-btn ba-btn-secondary" onClick={refresh}><RefreshCw size={16} /> Actualizar</button>
          </PageHeading>
          <div className={`ba-order-layout${selectedDemoDispatchOrder ? ' ba-order-layout-detail' : ''}`}>
            <section className="ba-panel">
              <div className="ba-panel-head"><div><h2>Pedidos de la sede</h2><p>Consulta el estado de cada despacho.</p></div></div>
              {ordersError ? <FetchError message={ordersError} refresh={refresh} /> : !demoDispatchOrders ? <Loading text="Consultando despachos…" />
                : demoDispatchOrders.length === 0 ? <Empty icon={<Truck size={24} />} title="Sin despachos de prueba" text="Los pedidos de prueba aparecen aquí después de enviarlos desde BOLT Cliente." />
                : <OrderRows orders={demoDispatchOrders} selected={selectedOrder} onSelect={order => setSelectedOrder(order.id)} />}
            </section>
            {selectedDemoDispatchOrder && <DemoDispatchPanel key={selectedDemoDispatchOrder.id} order={selectedDemoDispatchOrder} actor={actor} token={token}
              close={() => setSelectedOrder('')} openOrder={() => viewOrder(selectedDemoDispatchOrder)}
              viewInventory={() => openOrderInventory(selectedDemoDispatchOrder)} onDispatched={demoDispatched} />}
          </div>
        </> : token && <LiveAdminTools token={token} view="dispatch" storeId={storeId} orderRef={dispatchOrderRef} key={storeId ?? 'dispatch'} />)}

        {tab === 'tools' && !isDemo && token && <>
          <PageHeading title="Herramientas operativas" text={store?.name || 'Coordinación'} />
          <label className="ba-field ba-operation-tool">Módulo
            <select value={liveTool} onChange={event => {
              const next = liveOperationTools.find(item => item.id === event.target.value);
              if (next) setLiveTool(next.id);
            }}>
              {liveOperationTools.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          <LiveAdminTools token={token} view="tools" storeId={storeId} tool={liveTool} key={storeId ?? 'tools'} openDispatches={openLiveDispatches} />
        </>}

        {tab === 'expansion' && actor.role === 'COORDINACION' && <Suspense fallback={<Loading text="Cargando planificación territorial…" />}><ExpansionPlanner /></Suspense>}

        {tab === 'sales' && <SalesDashboard token={token} storeId={storeId} stores={session.stores} fetchReport={boltAdmin.sales} />}

        {tab === 'permissions' && <>
          <PageHeading title="Permisos" text="Consulta el acceso de tu perfil." />
          <section className="ba-panel ba-permissions">
            <div className="ba-panel-head"><div><h2>{actor.name}</h2><p>{roleLabel(actor)}</p></div><span className="ba-status ba-status-success"><ShieldCheck size={14} /> Sesión activa</span></div>
            <dl><div><dt>Sedes autorizadas</dt><dd>{session.stores.map(item => item.name).join(' · ') || 'Sin sede asignada'}</dd></div>
              <div><dt>Consultar pedidos, inventario y ventas</dt><dd>Autorizado en sus sedes</dd></div>
              <div><dt>Confirmar entregas</dt><dd>{actor.canConfirm ? 'Autorizado en sus sedes' : 'Sin permiso'}</dd></div>
              <div><dt>Ajustar existencias</dt><dd>{actor.canAdjustInventory ? 'Autorizado en sus sedes' : 'Sin permiso'}</dd></div>
              <div><dt>Administrar precios y promociones</dt><dd>{actor.canAdjustPrices ? 'Autorizado para el catálogo' : 'Sin permiso'}</dd></div>
            </dl>
            <button type="button" className="ba-btn ba-btn-secondary" disabled={busy} onClick={signOut}><LogOut size={16} /> Cerrar sesión</button>
          </section>
          {session.mfaRequired && session.mfaMethod !== 'email' && token && <div className="ba-panel ba-permissions"><AdminMfaMaintenance token={token} /></div>}
          {isDemo && session.profiles.length > 0 && <section className="ba-panel ba-permissions"><div className="ba-panel-head"><div><h2>Perfiles de prueba</h2><p>Cambia de perfil para verificar qué puede consultar y hacer cada sede.</p></div></div>
            <div className="ba-profiles">{session.profiles.map(profile => <button type="button" key={profile.id} className="ba-profile" disabled={busy} onClick={() => switchProfile(profile.id)}>
              <span className="ba-symbol">{profile.role === 'COORDINACION' ? <ShieldCheck size={17} /> : <Building2 size={17} />}</span><span><strong>{profile.name}</strong><small>{profile.role === 'COORDINACION' ? 'Todas las sedes' : 'Acceso de sede'}</small></span><ArrowRight size={16} />
            </button>)}</div></section>}
        </>}
      </main>
    </div>
  </div>;
}

function Metric({ label, value, icon, tone, onClick }: { label: string; value: number | null; icon: ReactNode; tone?: 'amber'; onClick: () => void }) {
  return <button type="button" className="ba-metric" onClick={onClick}>
    <span className={`ba-symbol${tone ? ' ba-symbol-amber' : ''}`}>{icon}</span><span><strong>{value === null ? '—' : number.format(value)}</strong><small>{label}</small></span><ArrowDownRight className="ba-metric-arrow" size={17} aria-hidden="true" />
  </button>;
}

function PageHeading({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return <div className="ba-page-heading"><div><h1>{title}</h1><p>{text}</p></div>{children && <div className="ba-heading-actions">{children}</div>}</div>;
}

function SearchBox({ label, value, change }: { label: string; value: string; change: (value: string) => void }) {
  return <label className="ba-search"><Search size={17} aria-hidden="true" /><span className="ba-sr">{label}</span><input type="search" placeholder={label} value={value} onChange={event => change(event.target.value)} /></label>;
}

function InventoryPriceCell({ item, editable, saving, edit }: { item: InventoryItem; editable: boolean; saving: boolean; edit: () => void }) {
  const price = item.price > 0 ? formatAdminPrice(item.price) : 'Sin precio';
  const discount = item.originalPrice ? Math.round(100 * (1 - item.price / item.originalPrice)) : 0;
  return <td className="ba-stock-price">
    {editable ? <button className="ba-stock-editable" type="button" disabled={saving} onClick={edit}
      aria-label={`Editar precio de ${item.name}, ${item.presentation}, ${price}`}>{price}</button> : <strong>{price}</strong>}
    {item.originalPrice !== null && <small><span className="ba-sr">Precio regular </span><del>{formatAdminPrice(item.originalPrice)}</del></small>}
    {discount > 0 && <small className="ba-stock-discount">{discount}% de descuento</small>}
  </td>;
}

function Loading({ text }: { text: string }) {
  return <p className="ba-loading" role="status"><LoaderCircle size={18} className="ba-spin" aria-hidden="true" />{text}</p>;
}

function FetchError({ message, refresh }: { message: string; refresh: () => void }) {
  return <div className="ba-fetch-error"><p className="ba-error" role="alert"><CircleAlert size={16} />{message}</p><button className="ba-btn ba-btn-secondary" onClick={refresh} type="button">Reintentar</button></div>;
}

function OrderRows({ orders, selected, onSelect }: { orders: AdminOrder[]; selected: string; onSelect: (order: AdminOrder) => void }) {
  return <div className="ba-table-scroll"><table className="ba-table ba-order-table"><thead><tr><th scope="col">Pedido</th><th scope="col">Estado</th><th scope="col">Productos</th><th scope="col"><span className="ba-sr">Detalle</span></th></tr></thead><tbody>
    {orders.map(order => {
      const mode = orderMode(order);
      const scheduled = mode === 'PROGRAMADO';
      return <tr key={order.id} data-selected={selected === order.id ? 'true' : undefined}>
        <th scope="row">
          <div className="ba-order-identity"><strong>{orderLabel(order)}</strong>
            {order.cargoTrialState && <strong>Prueba de Cargo · No alistar ni entregar</strong>}
            {mode && <span className={`ba-status ${scheduled ? 'ba-mode-scheduled' : 'ba-mode-turbo'}`}>{deliveryModeLabel(mode)}</span>}
          </div>
          {scheduled && <p className="ba-order-schedule"><DeliverySchedule window={order.scheduledWindow} showLabel /></p>}
          {order.payment?.method === 'KENNEDY_TRIAL_TRANSFER' && <small>{trialTransferLabel}</small>}
          <small>Recibido · {timeLabel(order.createdAt)}</small>
        </th>
        <td><Status status={order.fulfillmentStatus} cargoStatus={order.cargoStatus} dispatch={order.dispatch} /></td><td>{number.format(order.items.reduce((sum, item) => sum + item.quantity, 0))} ud.</td>
        <td><button type="button" className="ba-icon-btn" aria-label={`Ver pedido ${orderLabel(order)}`} onClick={() => onSelect(order)}><ChevronRight size={19} /></button></td>
      </tr>;
    })}
  </tbody></table></div>;
}

function AdminTurboTime({ order, shipment }: { order: ReceivedOrder; shipment?: NonNullable<AdminOrder['childShipments']>[number] }) {
  const mode = order.deliveryMode;
  const delivery = shipment ?? order;
  const status = visibleDeliveryStatus(delivery);
  const timing = shipment ? shipment.timing : order.timing;
  const [, tick] = useState(0);
  const running = status === 'EN_CAMINO' && timing?.source === 'PHYSICAL_PICKUP';
  useEffect(() => {
    if (!running) return;
    const update = () => tick(value => value + 1);
    const timer = window.setInterval(update, 1000);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [running]);
  if ((mode !== 'TURBO' && mode !== 'TURBO_DIVIDIDO') || (!shipment && order.isSplitOrder) || isPending(order)) return null;
  const now = Date.parse(timing?.serverTime ?? '') + (performance.now() - order.receivedAt);
  const pickedUpAt = timing?.source === 'PHYSICAL_PICKUP' ? timing.stages.pickedUpAt : null;
  return <>
    {pickedUpAt && <p className="ba-info">Recogida física (Bogotá) · <time dateTime={pickedUpAt}>
      {formatDateBogota(pickedUpAt)} · {pickupTime.format(new Date(pickedUpAt))}
    </time></p>}
    <OrderDeliveryTime mode={mode} status={status} timing={timing} now={now} />
  </>;
}

function OrderDetail({ order, trackingPath, token, actor, isDemo, close, viewDispatch, viewInventory, changed }: {
  order: ReceivedOrder; trackingPath?: string; token: string | null; actor: AdminActor; isDemo: boolean;
  close: () => void; viewDispatch: () => void; viewInventory: () => void; changed: (order: AdminOrder, message: string) => void;
}) {
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const canPrepare = !order.cargoTrialState && actor.canConfirm && (!order.demoReadOnly || (isDemo && order.demoCanPrepare));
  const canOpenDispatch = isDemo ? !!order.dispatch || (!!order.demoCustomerCheckout && !isClosed(order))
    : !!order.dispatch || (!isPending(order) && (!isClosed(order) || order.cargoStatus === 'ENTREGADO'));
  const cashToCollect = order.payment?.cashToCollect ?? 0;
  const reviewCollection = [order, ...order.childShipments ?? []].some(
    delivery => delivery.cargoStatus === 'PENDIENTE_REVISION' || delivery.cargoStatus === 'ENTREGADO',
  );
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    if (window.matchMedia('(max-width: 1050px)').matches) heading.current?.scrollIntoView({ block: 'start' });
  }, []);
  const prepare = async (status: FulfillmentStatus, shipmentId?: string) => {
    if (preparing) return;
    setPreparing(true); setError('');
    try {
      if (status === 'CONFIRMADO') {
        const result = await boltAdmin.startPreparation(token, order.id, shipmentId);
        changed(result, 'Preparación iniciada.');
      } else {
        if (order.cargoPackageCheck && !window.confirm('Antes de marcar el pedido como preparado, confirma que hay inventario, el paquete cerrado pesa como máximo 1 kg y cabe en 43 × 43 × 43 cm. ¿Cumple las tres condiciones?')) return;
        const result = await boltAdmin.readyForDispatch(token, order.id, shipmentId, order.cargoPackageCheck);
        changed(result, shipmentId ? 'Entrega preparada para recoger.' : 'Pedido preparado para recoger.');
      }
    } catch (failure) { setError(errorText(failure)); }
    finally { setPreparing(false); }
  };
  const simulateDelivery = async () => {
    if (preparing) return;
    setPreparing(true); setError('');
    try {
      const result = await boltAdmin.simulateInventoryDelivery(token, order.id);
      changed(result, 'Entrega simulada registrada sin cobro.');
    } catch (failure) { setError(errorText(failure)); }
    finally { setPreparing(false); }
  };
  function preparationButton(status: keyof typeof statusLabels, shipmentId?: string) {
    if (!canPrepare || (status !== 'CONFIRMADO' && status !== 'EN_ALISTAMIENTO')) return null;
    if (status === 'CONFIRMADO' && order.preparationStartsAt) return null;
    return <button type="button" className="ba-btn ba-btn-primary" disabled={preparing} onClick={() => void prepare(status, shipmentId)}>
      {preparing ? <LoaderCircle size={16} className="ba-spin" /> : <Box size={16} />} {status === 'CONFIRMADO' ? 'Iniciar preparación' : 'Marcar preparado para recoger'}
    </button>;
  }
  return <section className="ba-panel ba-order-detail" aria-label="Detalle del pedido">
    <div className="ba-panel-head"><div><p>Detalle del pedido</p><h2 ref={heading} tabIndex={-1}>{orderLabel(order)}</h2></div><button className="ba-icon-btn" type="button" aria-label="Cerrar detalle del pedido" onClick={close}><X size={19} /></button></div>
    <div className="ba-order-body">
      <Status status={order.fulfillmentStatus} cargoStatus={order.cargoStatus} dispatch={order.dispatch} />
      {!order.isSplitOrder && <AdminTurboTime order={order} />}
      <dl className="ba-order-meta"><div><dt>Sede</dt><dd>{order.storeName}</dd></div><div><dt>Recibido</dt><dd>{timeLabel(order.createdAt)}</dd></div>
        <div><dt>Modalidad</dt><dd>{deliveryModeLabel(orderMode(order))}</dd></div>
        {orderMode(order) === 'PROGRAMADO' && <div><dt>Franja</dt><dd><DeliverySchedule window={order.scheduledWindow} /></dd></div>}
        {order.preparationStartsAt && <div><dt>Alistamiento previsto</dt>
          <dd><time dateTime={order.preparationStartsAt}>{formatDateBogota(order.preparationStartsAt)} · {formatTimeBogota(order.preparationStartsAt)}</time></dd>
        </div>}
        {order.customer?.name && <div><dt>Cliente</dt><dd>{order.customer.name}{order.customer.phone && <> · {order.customer.phone}</>}</dd></div>}
        {order.deliveryAddress?.address && <div><dt>Destino</dt><dd>{order.deliveryAddress.address}</dd></div>}
        {typeof order.deliveryAddress?.details === 'string' && order.deliveryAddress.details.trim() &&
          <div><dt>Detalles de entrega</dt><dd>{order.deliveryAddress.details.trim()}</dd></div>}
      </dl>
      <section className="ba-order-items"><h3>Productos</h3><ul>{order.items.map(item => <li key={`${item.productId}:${item.sku}`}><span>{item.name}<small>{item.presentation}</small></span><strong>×{number.format(item.quantity)}</strong></li>)}</ul>
        <div><span>{isPending(order) ? 'Subtotal de productos' : 'Total del pedido'}</span><strong>{formatCOP(isPending(order) ? order.totals.subtotal : order.totals.total)}</strong></div>
      </section>
      {order.payment?.method === 'KENNEDY_TRIAL_TRANSFER' &&
        <p className="ba-info"><FlaskConical size={16} aria-hidden="true" /> {trialTransferLabel}</p>}
      {!order.demoCustomerCheckout && order.payment?.method === 'CASH_ON_DELIVERY' && order.payment.status === 'PENDIENTE' && cashToCollect > 0 &&
      <p className="ba-info">{order.demoCashCheckout ? 'Efectivo de prueba' :
        reviewCollection ? 'Recaudo por verificar' : 'Efectivo por recaudar'} · {formatCOP(cashToCollect)}</p>}
      {order.demoCustomerCheckout && <p className="ba-info"><FlaskConical size={16} aria-hidden="true" /> Pedido de prueba{order.payment?.cashToCollect === 0 && <> · Recaudo {formatCOP(order.payment.cashToCollect)}</>}</p>}
      {order.deliveryReview?.status === 'SIMULATED' && <p className="ba-info">Entrega simulada sin cobro.</p>}
      {isDemo && actor.role === 'COORDINACION' && order.canSimulateDelivery &&
        <button type="button" className="ba-btn ba-btn-primary" disabled={preparing} onClick={() => void simulateDelivery()}>
          Simular entrega sin cobro
        </button>}
      {order.cargoTrialState && <p role="status"><strong>Prueba de Cargo · No alistar ni entregar.</strong>{' '}
        {order.cargoTrialState === 'CANCELLED' ? 'Cancelación confirmada.' :
          order.cargoTrialState === 'REVIEW' ? 'Verifica la orden en Cargo.' :
          order.cargoTrialState === 'PENDING' ? 'Pendiente de solicitar la cancelación. Verifica la orden en Cargo.' : 'Cancelación solicitada.'}</p>}
      {order.demoReadOnly && !order.demoCanPrepare && !order.canSimulateDelivery && order.deliveryReview?.status !== 'SIMULATED' &&
        <p className="ba-info">Pedido recibido desde BOLT Cliente. Disponible para consulta en la demo.</p>}
      {!order.demoReadOnly && isPending(order) && (actor.canConfirm ? <DeliveryReviewPanel order={order} token={token} isDemo={isDemo}
        onConfirmed={result => changed(result, 'Entrega confirmada. Puedes consultar el nuevo estado del pedido.')} />
        : <p className="ba-info"><ShieldCheck size={16} /> Tu perfil no puede confirmar entregas.</p>)}
      {order.isSplitOrder ? order.childShipments?.map(child => <section key={child.shipmentId} className="ba-order-items" aria-label={`Entrega ${child.shipmentIndex}`}>
        <h3>Entrega {child.shipmentIndex}</h3><Status status={child.fulfillmentStatus} cargoStatus={child.cargoStatus} />
        <AdminTurboTime order={order} shipment={child} />
        <ul>{child.items.map(item => <li key={`${item.productId}:${item.presentation}`}><span>{item.name}<small>{item.presentation}</small></span><strong>×{number.format(item.quantity)}</strong></li>)}</ul>
        {preparationButton(visibleDeliveryStatus(child), child.shipmentId)}
        <ShipmentTimes times={child.shipmentTimes} />
      </section>) : preparationButton(visibleDeliveryStatus(order))}
      {!order.isSplitOrder && <ShipmentTimes times={order.shipmentTimes} />}
      {(!isDemo || order.demoCustomerCheckout || order.demoCashCheckout) && order.items.length === 1 && !isClosed(order) && <button type="button" className="ba-btn ba-btn-secondary" onClick={viewInventory}><Box size={16} aria-hidden="true" /> Ver reserva en Inventario</button>}
      {canOpenDispatch && <button type="button" className="ba-btn ba-btn-secondary" onClick={viewDispatch}><Truck size={16} aria-hidden="true" /> Ver despacho</button>}
      {error && <p className="ba-error" role="alert"><CircleAlert size={16} />{error}</p>}
      {!!order.statusHistory?.length && <details className="ba-order-history"><summary>Historial del pedido</summary>
        <ul>{[...order.statusHistory].reverse().map((item, index) => <li key={`${item.timestamp}:${index}`}>
          <span>{statusLabels[item.newStatus] || item.newStatus}</span><small>{timeLabel(item.timestamp)}{item.actor?.name && ` · ${item.actor.name}`}</small>
        </li>)}</ul></details>}
      {trackingPath && <a href={trackingPath} target="_blank" rel="noopener" className="ba-btn ba-btn-secondary">Ver seguimiento del cliente <ArrowUpRight size={16} /></a>}
    </div>
  </section>;
}

function trackingPathFor(order: AdminOrder) {
  if (!api.hasOrderAccess(order.id)) return undefined;
  const base = order.demoCustomerCheckout || order.demoCashCheckout ? '/pedido/' : '/simulacion/cliente/';
  return base + encodeURIComponent(order.id);
}

function DemoDispatchPanel({ order, actor, token, close, openOrder, viewInventory, onDispatched }: {
  order: ReceivedOrder; actor: AdminActor; token: string | null;
  close: () => void; openOrder: () => void; viewInventory: () => void; onDispatched: (order: AdminOrder) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const dispatch = order.dispatch;
  const dispatchStatus = ({
    PENDING: 'Pendiente de asignación',
    SEARCHING: 'Buscando conductor',
    OFFER_PENDING: 'Oferta enviada al conductor',
    ASSIGNED: 'Conductor asignado',
    PICKED_UP: 'En camino',
    DELIVERED: 'Entregado',
    INCIDENT: 'Con incidencia',
    CANCELLED: 'Cancelado',
    SEARCH_EXHAUSTED: 'Sin conductor disponible',
  } as Record<string, string>)[dispatch?.status ?? ''];
  const trackingPath = trackingPathFor(order);
  const canSimulate = actor.canConfirm && order.demoCustomerCheckout && !order.demoReadOnly && order.fulfillmentStatus === 'LISTO_PARA_DESPACHO';

  async function simulateDispatch() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await boltAdmin.demoDispatch(token, order.id);
      onDispatched(result.order);
    } catch (failure) { setError(errorText(failure)); }
    finally { inFlight.current = false; setBusy(false); }
  }

  return <section className="ba-panel ba-order-detail" aria-label="Detalle del despacho">
    <div className="ba-panel-head"><div><p>{order.demoCustomerCheckout || order.demoCashCheckout ? 'Despacho de prueba' : 'Despacho'}</p><h2>{dispatch?.code || orderLabel(order)}</h2></div>
      <button className="ba-icon-btn" type="button" aria-label="Cerrar detalle del despacho" onClick={close}><X size={19} /></button>
    </div>
    <div className="ba-order-body">
      <Status status={order.fulfillmentStatus} cargoStatus={order.cargoStatus} dispatch={order.dispatch} />
      <dl className="ba-order-meta">
        <div><dt>Pedido</dt><dd>{orderLabel(order)}</dd></div>
        <div><dt>Sede</dt><dd>{order.storeName}</dd></div>
        <div><dt>Modalidad</dt><dd>{deliveryModeLabel(orderMode(order))}</dd></div>
        {(order.demoCashCheckout || (dispatch?.providerId === 'rappi-cargo' && !order.cargoStatus &&
          ['EN_ALISTAMIENTO', 'LISTO_PARA_DESPACHO', 'REPARTIDOR_ASIGNADO'].includes(order.fulfillmentStatus))) &&
          dispatchStatus && <div><dt>Estado del despacho</dt><dd>{dispatchStatus}</dd></div>}
        {dispatch?.providerId === 'rappi-cargo' && <div><dt>Primer aviso de Rappi Cargo</dt><dd>
          {dispatch.cargoWebhookReceivedAt ? timeLabel(new Date(dispatch.cargoWebhookReceivedAt).toISOString()) : 'Sin aviso registrado'}
        </dd></div>}
        {dispatch?.driverName && <div><dt>{dispatch.providerId === 'rappi-cargo' ? 'Repartidor de Rappi Cargo' : 'Repartidor de prueba'}</dt><dd>{dispatch.driverName}</dd></div>}
        {orderMode(order) === 'PROGRAMADO' && <div><dt>Franja</dt><dd><DeliverySchedule window={order.scheduledWindow} /></dd></div>}
        {order.demoCashCheckout && order.payment?.cashToCollect !== undefined && <div><dt>Efectivo de prueba</dt><dd>{formatCOP(order.payment.cashToCollect)}</dd></div>}
        {!order.demoCashCheckout && order.payment?.cashToCollect === 0 && <div><dt>Recaudo</dt><dd>{formatCOP(order.payment.cashToCollect)}</dd></div>}
      </dl>
      {isPending(order) && <p className="ba-info">Este pedido requiere revisión de entrega. Consulta el detalle del pedido.</p>}
      {order.demoCustomerCheckout && ['CONFIRMADO', 'EN_ALISTAMIENTO'].includes(order.fulfillmentStatus) &&
        <p className="ba-info">Al terminar la preparación, abre el pedido y selecciona «Marcar preparado para recoger».</p>}
      <AdminTurboTime order={order} />
      {canSimulate && <button type="button" className="ba-btn ba-btn-primary" disabled={busy} onClick={() => void simulateDispatch()}>
        {busy ? <LoaderCircle size={16} className="ba-spin" /> : <Truck size={16} aria-hidden="true" />} Simular recogida sin cobro
      </button>}
      {error && <p className="ba-error" role="alert"><CircleAlert size={16} aria-hidden="true" />{error}</p>}
      <button type="button" className="ba-btn ba-btn-secondary" onClick={openOrder}>Ver pedido <ArrowRight size={16} aria-hidden="true" /></button>
      {!isClosed(order) && (order.demoCustomerCheckout || order.demoCashCheckout) && <button type="button" className="ba-btn ba-btn-secondary" onClick={viewInventory}><Box size={16} aria-hidden="true" /> Ver reserva en Inventario</button>}
      {trackingPath && <a href={trackingPath} target="_blank" rel="noopener" className="ba-btn ba-btn-secondary">Ver seguimiento del cliente <ArrowUpRight size={16} aria-hidden="true" /></a>}
    </div>
  </section>;
}

function InventoryHistory({ storeId, token, revision }: { storeId: string; token: string | null; revision: number }) {
  const [adjustments, setAdjustments] = useState<InventoryAdjustment[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    void boltAdmin.inventoryAdjustments(token, storeId, controller.signal).then(result => {
      if (!controller.signal.aborted) setAdjustments(result.adjustments);
    }).catch(failure => { if (!controller.signal.aborted) setError(errorText(failure)); });
    return () => controller.abort();
  }, [storeId, token, revision]);

  return <section className="ba-panel ba-stock-history" aria-labelledby="ba-inventory-history-title">
    <div className="ba-panel-head"><h2 id="ba-inventory-history-title">Ajustes manuales recientes</h2></div>
    {error ? <p className="ba-error" role="alert"><CircleAlert size={16} aria-hidden="true" />{error}</p>
      : !adjustments ? <Loading text="Consultando ajustes…" />
        : adjustments.length === 0 ? <p className="ba-history-empty">Todavía no hay ajustes registrados para esta sede.</p>
          : <div className="ba-table-scroll"><table className="ba-table"><thead><tr>
            <th scope="col">Producto / SKU</th><th scope="col">Existencias</th><th scope="col">Motivo</th><th scope="col">Registrado por</th>
          </tr></thead><tbody>{adjustments.map(adjustment => <tr key={adjustment.id}>
            <th scope="row"><strong>{adjustment.name}</strong><small>{[adjustment.presentation, adjustment.sku].filter(Boolean).join(' · ')}</small></th>
            <td className="ba-history-stock">{number.format(adjustment.before)} → {number.format(adjustment.after)}</td>
            <td>{adjustment.reason || 'Sin motivo registrado'}</td>
            <td><strong>{adjustment.actorName || 'Sin responsable registrado'}</strong><small>{timeLabel(adjustment.timestamp)}</small></td>
          </tr>)}</tbody></table></div>}
  </section>;
}
