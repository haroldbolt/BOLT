import { firstPartySessions } from './lib/browserSessionPolicy';
import { backendFetch, isBoltSplitDeployment, customerNavigationPath, customerNavigationUrl } from './lib/backendRequest';
import {BrandsView,BrandsShortcut} from './components/customer/BrandsView';
import {activeCatalog,catalogBrands,customerCatalog,orderablePresentation,matchesBrand,normalizeBrand,type CatalogSection,type BrandEntry} from './lib/brandDirectory';
import {matchesCatalogCategory} from './lib/catalogCategories';
import {useCustomer} from './customer/client';
import {AccountAccessDialog, storefrontAccessMode, type AccountAccessMode} from './customer/AccountPages';
import {FAVORITES_KEY} from './customer/data';
import {beginDeviceLocation, type DeviceLocationAttempt} from './lib/deviceLocation';
import {deleteEntrancePhoto,cleanAbandonedEntrancePhotos} from './lib/entrancePhotos';
import {TrackingRecovery} from './components/customer/TrackingRecovery';
import {DriverPanel} from './components/dispatch/DriverPanel';
import {DispatchSimulation} from './components/dispatch/DispatchSimulation';
import {SimulationBanner} from './components/dispatch/DispatchUi';
import { useGuestAddresses } from './components/customer/useGuestAddresses';
import { SavedAddressesModal } from './components/customer/SavedAddressesModal';
import type { AddressDestination, SavedAddress } from './lib/guestAddresses';
import { COVERAGE_NOTICE } from './data/coverageConfig';
import {PresentationProvider} from './components/customer/PresentationContext';
import { saleVariant, salesCatalog } from './lib/variantCommerce';
import { useGuestCart } from './components/customer/useGuestCart';
import { productReference, readCartReference, resolveGuestCart, type CartReference } from './lib/guestCart';
import React, { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from 'react';
import { flushSync } from 'react-dom';
import { Header } from './components/customer/Header';
import { BoltLoading, BoltReadyStrike } from './components/common/BoltLoading';
import { CampaignBanner } from './components/customer/CampaignBanner';
import { ProductCard } from './components/customer/ProductCard';
import { ProductPhotoSearch } from './components/customer/ProductPhotoSearch';
import { CategoryCollageCard } from './components/customer/CategoryCollageCard';
import { FarmaciaView } from './components/customer/FarmaciaView';
import { ProductDetailModal } from './components/customer/ProductDetailModal';
import { FloatingNav, type CustomerDestination, type CustomerNavTab } from './components/customer/FloatingNav';
import { CustomerOrdersPage } from './components/customer/CustomerOrdersPage';
import { CartDrawer } from './components/customer/CartDrawer';
import { CheckoutModal } from './components/customer/CheckoutModal';
import { clearCargoTrialIntent, exitCargoTrial, readCargoTrialIntent, rememberCargoTrialIntent } from './lib/cargoTrialIntent';
import { KENNEDY_TRIAL_PRICE_COP, visibleDeliveryCharges } from './lib/checkoutReadiness';
import { formatCOP } from './lib/formatters';
import { OrderConfirmationPage } from './components/customer/OrderConfirmationPage';
import { OrderTracking } from './components/customer/OrderTracking';
import { DemoCustomerCheckout } from './components/customer/DemoCustomerCheckout';
import { OrderHistoryModal } from './components/customer/OrderHistoryModal';
import { PushNotificationBanner } from './components/notifications/PushNotificationBanner';
import { NotificationCenterModal } from './components/notifications/NotificationCenterModal';
import { useDeliveryNotifications } from './components/notifications/useDeliveryNotifications';
import { isDeliveryClosed } from './components/common/fulfillmentLabels';
import { onOrdersResume, rememberTrackingOrder, resolveTrackingOrder, selectedTrackingOrder } from './lib/orderTrackingSelection';
import { AddressConfirmationModal } from './components/customer/AddressConfirmationModal';
import { filterCatalog } from './lib/catalogFilters';
import { SearchFilters, ActiveFilterChips, INITIAL_FILTER_STATE } from './components/catalog/SearchFilters';
import { ProductCompareBar } from './components/customer/ProductCompareBar';
import { ProductCompareModal } from './components/customer/ProductCompareModal';
import { CoachMarkTour } from './components/customer/CoachMarkTour';
import { WishlistView } from './components/customer/WishlistView';
import { SaveToWishlistModal } from './components/customer/SaveToWishlistModal';
import { ScheduledDeliveryModal } from './components/customer/ScheduledDeliveryModal';

import { Product, Store, CartItem, MainCategory, Order, DeliveryMode, ScheduledDeliveryWindow, ProductFilterState, WishlistCollection, WishlistItem } from './types';
import { DeliveryQuote, LatLng } from './lib/deliveryService';
import { INITIAL_PRODUCTS, INITIAL_STORES } from './data/seedData';
import { api } from './lib/api';
import { pushService } from './lib/notifications';

const EMPTY_ORDERS: Order[] = [];

export default function App() {
  const customerSession=useCustomer();
  const customerStorage=customerSession.storage;
  const showStorefrontAccess = !!customerSession.config?.configured && !customerSession.user;
  // Navigation / Routing
  const [currentPath, setCurrentPath] = useState<string>(() => customerNavigationPath(window.location));
  const checkoutPage = /^\/checkout\/?$/.test(currentPath);
  const ordersPage = /^\/pedidos\/?$/.test(currentPath);
  const [directPurchase, setDirectPurchase] = useState(() => readCartReference(window.history.state?.directPurchase));
  const orderRoute = currentPath.match(/^\/(?:pedido|confirmacion)\/([a-zA-Z0-9_-]+)\/?$/);
  const [photoNotice, setPhotoNotice] = useState<{ orderId: string; message: string } | null>(null);
  const [accountAccess, setAccountAccess] = useState<AccountAccessMode | null>(() =>
    currentPath === '/' ? storefrontAccessMode(new URLSearchParams(window.location.search)) : null);

  function dismissAccountAccess() {
    setAccountAccess(null);
    const url = new URL(window.location.href);
    if (!storefrontAccessMode(url.searchParams)) return;
    for (const key of ['acceso', 'proveedor', 'verificado', 'error', 'error_description']) url.searchParams.delete(key);
    window.history.replaceState(window.history.state, '', url);
  }

  // Quota Defense state required by Google Maps skill
  const [webMapIssue, setWebMapIssue] = useState<'authorization' | 'quota' | 'unavailable' | null>(null);

  // App data state
  const [stores, setStores] = useState<Store[]>(() => isBoltSplitDeployment() ? [] : INITIAL_STORES.filter(store => store.isActive));
  const [products, setProducts] = useState<Product[]>(() => isBoltSplitDeployment() ? [] : INITIAL_PRODUCTS);
  const orderScope = customerSession.user?.id ?? null;
  const [orderHistory, setOrderHistory] = useState<{ scope: string | null; orders: Order[]; ordersPage: boolean; error?: string } | null>(null);
  const currentHistory = orderHistory?.scope === orderScope && (!ordersPage || orderHistory.ordersPage) ? orderHistory : null;
  const orders = currentHistory?.orders ?? EMPTY_ORDERS;
  const activeOrders = useMemo(() => orders.filter(order => !isDeliveryClosed(order))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)), [orders]);
  const [selectedOrderId, setSelectedOrderId] = useState(() => ordersPage ? selectedTrackingOrder(window.history.state) : undefined);
  const activeOrderId = resolveTrackingOrder(activeOrders, selectedOrderId);
  const linkedOrderId = orderRoute?.[1];
  useEffect(() => {
    if (linkedOrderId) setSelectedOrderId(linkedOrderId);
    else if (ordersPage && activeOrderId) {
      setSelectedOrderId(activeOrderId);
      rememberTrackingOrder(window.history, activeOrderId);
    }
  }, [linkedOrderId, ordersPage, activeOrderId]);
  useDeliveryNotifications(orders, orderScope, (ordersPage ? activeOrderId : orderRoute?.[1]) ?? null,
    currentPath === '/' || checkoutPage || ordersPage || !!orderRoute);
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [customerDemoCheckoutEnabled, setCustomerDemoCheckoutEnabled] = useState(false);
  useEffect(() => {
    if (currentPath !== '/' || isBoltSplitDeployment()) return;
    const controller = new AbortController();
    backendFetch('/api/v1/simulation/cash-review', { signal: controller.signal, cache: 'no-store' })
      .then(response => response.ok && response.headers.get('content-type')?.includes('application/json') ? response.json() : null)
      .then(data => { if (!controller.signal.aborted) setCustomerDemoCheckoutEnabled(data?.enabled === true); })
      .catch(() => { if (!controller.signal.aborted) setCustomerDemoCheckoutEnabled(false); });
    return () => controller.abort();
  }, [currentPath]);

  // Customer UI state
  const [selectedCategory, setSelectedCategory] = useState<CatalogSection>('Todo');
  const [selectedBrandId,setSelectedBrandId]=useState<string|null>(null);
  const [currentTab, setCurrentTab] = useState<CustomerNavTab>('turbo');
  const [searchQuery, setSearchQuery] = useState('');
  const hasSearch = Boolean(searchQuery.trim());
  const homeFeed = useRef<HTMLDivElement>(null);
  const [leavingHome, setLeavingHome] = useState(false);
  const fadingHome = leavingHome && hasSearch && currentTab === 'turbo' && selectedCategory === 'Todo';

  function changeSearch(value: string) {
    if (!value.trim()) {
      setLeavingHome(false);
      document.getElementById('catalog-text-search')?.focus({ preventScroll: true });
    } else if (!hasSearch && homeFeed.current && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setLeavingHome(true);
    }
    setSearchQuery(value);
  }

  useLayoutEffect(() => {
    if (!leavingHome) return;
    const home = homeFeed.current;
    const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const finish = () => setLeavingHome(false);
    if (!fadingHome || !home?.animate || motionPreference.matches) {
      finish();
      return;
    }
    const fade = home.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 120, easing: 'ease-out', fill: 'forwards',
    });
    fade.addEventListener('finish', finish);
    motionPreference.addEventListener('change', finish);
    return () => {
      motionPreference.removeEventListener('change', finish);
      fade.removeEventListener('finish', finish);
      fade.cancel();
    };
  }, [leavingHome, fadingHome]);
  const [isPhotoSearchOpen, setIsPhotoSearchOpen] = useState(false);
  const [productFilters, setProductFilters] = useState<ProductFilterState>(INITIAL_FILTER_STATE);
  const [isMobileFiltersOpen, setIsMobileFiltersOpen] = useState(false);
  const [favorites,setFavorites]=useState<Record<string,boolean>>(()=>{try{return JSON.parse(customerStorage?.getItem(FAVORITES_KEY)||'{}')}catch{return {}}});
  useEffect(() => {
    try {
      customerStorage?.setItem(FAVORITES_KEY, JSON.stringify(favorites));
    } catch {
      // Keep favorites usable in memory if the browser refuses persistence.
    }
  }, [favorites]);

  // Product comparison state (max 3 products)
  const [compareProducts, setCompareProducts] = useState<Product[]>([]);
  const [isCompareModalOpen, setIsCompareModalOpen] = useState(false);
  const [compareLimitWarning, setCompareLimitWarning] = useState<string | null>(null);

  // Wishlist & Custom Collections state
  const [wishlistCollections, setWishlistCollections] = useState<WishlistCollection[]>(() => {
    try {
      const stored = customerStorage?.getItem('bolt_pets_wishlist_collections');
      if (stored) {
        return JSON.parse(stored);
      }
    } catch (e) {
      console.warn('Error reading stored wishlist collections:', e);
    }
    return [];
  });

  const [saveModalProduct, setSaveModalProduct] = useState<Product | null>(null);
  const [isSaveModalOpen, setIsSaveModalOpen] = useState(false);

  // Persist lists in the current guest/device or authenticated account scope
  useEffect(() => {
    try {
      customerStorage?.setItem('bolt_pets_wishlist_collections', JSON.stringify(wishlistCollections));
    } catch (e) {
      console.warn('Error saving wishlist collections:', e);
    }
  }, [wishlistCollections]);

  // Set of all product IDs currently present in at least one wishlist collection
  const wishlistProductIds = useMemo(() => {
    const set = new Set<string>();
    wishlistCollections.forEach(c => {
      c.items.forEach(i => set.add(i.productId));
    });
    return set;
  }, [wishlistCollections]);

  const handleOpenSaveToWishlist = (product: Product) => {
    setSaveModalProduct(product);
    setIsSaveModalOpen(true);
  };

  const handleToggleProductInCollection = (collectionId: string, productId: string) => {
    setWishlistCollections(prev => {
      return prev.map(col => {
        if (col.id !== collectionId) return col;
        const exists = col.items.some(i => i.productId === productId);
        const updatedItems = exists ? col.items.filter(i => i.productId !== productId)
          : [...col.items, { productId, addedAt: new Date().toISOString() }];
        return {
          ...col,
          items: updatedItems,
          updatedAt: new Date().toISOString(),
        };
      });
    });
  };

  const handleCreateCollection = (name: string, icon?: string, initialProductId?: string) => {
    const newId = `col-${Date.now().toString(36)}`;
    const newCol: WishlistCollection = {
      id: newId,
      name,
      icon: icon || '📦',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      items: initialProductId ? [{ productId: initialProductId, addedAt: new Date().toISOString() }] : [],
    };

    setWishlistCollections(prev => [newCol, ...prev]);
  };

  const handleDeleteCollection = (collectionId: string) => {
    const target = wishlistCollections.find(c => c.id === collectionId);
    if (!target) return;
    setWishlistCollections(prev => prev.filter(c => c.id !== collectionId));
  };

  const handleUpdateItemNote = (collectionId: string, productId: string, notes: string) => {
    setWishlistCollections(prev => {
      return prev.map(col => {
        if (col.id !== collectionId) return col;
        return {
          ...col,
          items: col.items.map(item => {
            if (item.productId !== productId) return item;
            return { ...item, notes };
          }),
          updatedAt: new Date().toISOString(),
        };
      });
    });
  };

  const handleMoveCollectionToCart = (collectionId: string) => {
    const col = wishlistCollections.find(c => c.id === collectionId);
    if (!col || col.items.length === 0) return;

    col.items.forEach(item => {
      const prod = products.find(p => p.id === item.productId);
      if (prod) handleAddToCart(prod);
    });
    setIsCartOpen(true);
  };

  // Cart state
  const [cartCatalog, setCartCatalog] = useState<Product[] | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState('');
  const [showStartupStrike, setShowStartupStrike] = useState(false);
  const startupStrikePlayed = useRef(false);
  const catalogRequest = useRef(0);
  useLayoutEffect(() => {
    if (startupStrikePlayed.current || currentPath !== '/' || catalogLoading || !cartCatalog ||
        document.documentElement.dataset.boltSurface !== 'cliente') return;
    startupStrikePlayed.current = true;
    setShowStartupStrike(true);
  }, [cartCatalog, catalogLoading, currentPath]);
  const { items: cartItems, unavailable: unavailableCartItems, references: cartReferences, warning: cartStorageWarning, store: guestCart } = useGuestCart(cartCatalog);
  const cartBlockReason = catalogLoading ? 'Actualizando tu carrito con el catálogo vigente…' : catalogError ||
    (unavailableCartItems.length ? 'Revisa las presentaciones que ya no están disponibles antes de continuar.' :
    cartItems.some(item => !Number.isFinite(item.product.price) || item.product.price <= 0) ? 'Hay una presentación con precio pendiente de confirmar.' : '');
  const directBasket = useMemo(() => checkoutPage && directPurchase
    ? resolveGuestCart([directPurchase], cartCatalog)
    : null, [checkoutPage, directPurchase, cartCatalog]);
  const deliveryItems = directBasket?.items ?? cartItems;
  const unavailableDeliveryItems = directBasket?.unavailable ?? unavailableCartItems;
  const checkoutBlockReason = directBasket ? (
    catalogLoading ? 'Actualizando el precio y la disponibilidad de tu producto…' : catalogError ||
    (unavailableDeliveryItems.length ? 'Esta presentación ya no está disponible. Vuelve al catálogo para elegir otra.' :
    deliveryItems.some(item => !Number.isFinite(item.product.price) || item.product.price <= 0) ? 'El precio de esta presentación está pendiente de confirmar.' : '')
  ) : cartBlockReason;
  const refreshCatalog = useCallback(async () => {
    const requestId = ++catalogRequest.current;
    setCatalogLoading(true); setCatalogError('');
    try {
      const loaded = await api.getCatalog(undefined, { requireServer: true, signal: AbortSignal.timeout(12000) });
      if (requestId !== catalogRequest.current) return false;
      setProducts(loaded); setCartCatalog(loaded);
      return true;
    } catch {
      if (requestId === catalogRequest.current) setCatalogError('No se pudo actualizar el catálogo. Tus selecciones siguen guardadas; reintenta para validar precio y disponibilidad.');
      return false;
    } finally {
      if (requestId === catalogRequest.current) setCatalogLoading(false);
    }
  }, []);
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [isOrderHistoryOpen, setIsOrderHistoryOpen] = useState(false);
  const [isNotificationCenterOpen, setIsNotificationCenterOpen] = useState(false);
  const [unreadNotificationsCount, setUnreadNotificationsCount] = useState<number>(() => pushService.getUnreadCount());

  // Delivery Address & Authoritative Delivery Quote context
  const [coverageAlert,setCoverageAlert]=useState(false);
  const addressBook = useGuestAddresses();
  const addressStore = addressBook.store;
  const photoReferences=useMemo(()=>[...addressBook.addresses.map(a=>a.referencePhotoId),addressBook.current?.referencePhotoId].filter((id):id is string=>!!id),[addressBook.addresses,addressBook.current]);
  const previousPhotos=useRef<string[]>(photoReferences);
  useEffect(()=>{
    for(const id of previousPhotos.current)if(!photoReferences.includes(id))void deleteEntrancePhoto(id);
    previousPhotos.current=photoReferences;
    void cleanAbandonedEntrancePhotos(photoReferences);
  },[photoReferences]);
  const customerAddress = addressBook.current?.address || '';
  const customerAddressDetails = addressBook.current?.details || '';
  const customerCoordinates = addressBook.current?.coordinates;
  const customerTerritory = useMemo(()=>({municipality:addressBook.current?.municipality,locality:addressBook.current?.locality,neighborhood:addressBook.current?.neighborhood}),[addressBook.current?.municipality,addressBook.current?.locality,addressBook.current?.neighborhood]);
  // Selecting the same address again or changing the address book also refreshes coverage.
  const destination = useMemo(() => customerAddress.trim() && customerCoordinates
    ? {address:customerAddress, details:customerAddressDetails, coordinates:customerCoordinates, ...customerTerritory}
    : null, [customerAddress, customerAddressDetails, customerCoordinates, customerTerritory, addressBook.selectionRevision, addressStore]);
  const [coverageState, setCoverageState] = useState<{destination: NonNullable<typeof destination>; quote: DeliveryQuote | null}>();
  const activeCoverage = coverageState?.destination === destination ? coverageState : undefined;
  const addressCoverage = activeCoverage?.quote ?? null;
  const coverageFailed = activeCoverage?.quote === null;
  const [quoteState,setQuoteState]=useState<{quote:DeliveryQuote;destination:typeof destination;items:CartItem[]}|null>(null);
  const deliveryQuote=quoteState?.destination===destination && quoteState.items===deliveryItems ? quoteState.quote : null;
  const [trialIntent, setTrialIntent] = useState(readCargoTrialIntent);
  const [exitingTrial, setExitingTrial] = useState(false);
  const [exitFailed, setExitFailed] = useState(false);
  const protectTrial = trialIntent ?? (deliveryQuote?.shippingOnlyTrial || addressCoverage?.shippingOnlyTrial
    ? 'solo-envio' : deliveryQuote?.cargoOwnerTest || addressCoverage?.cargoOwnerTest ? 'kennedy' : undefined);
  useEffect(() => {
    if (!protectTrial) return;
    setTrialIntent(protectTrial);
    rememberCargoTrialIntent(protectTrial);
  }, [protectTrial]);
  async function leaveTrial() {
    setExitingTrial(true);
    setExitFailed(false);
    try { await exitCargoTrial(); }
    catch { setExitFailed(true); setExitingTrial(false); }
  }
  const setDeliveryQuote=useCallback((quote:DeliveryQuote|null)=>setQuoteState(quote?{quote,destination,items:deliveryItems}:null),[destination,deliveryItems]);
  const currentStore=deliveryQuote ? stores.find(s=>s.id===deliveryQuote.assignedStoreId) || null : null;
  const [isAddressBookOpen,setIsAddressBookOpen]=useState(false);
  const [addressBookMessage,setAddressBookMessage]=useState('');
  const [addressDraft,setAddressDraft]=useState<AddressDestination|null>(null);
  const [editingAddress,setEditingAddress]=useState<SavedAddress|null>(null);
  const deliveryRequest=useRef(0);
  const announcedAddress=useRef<typeof destination>(null);
  const [selectedDeliveryMode, setSelectedDeliveryMode] = useState<DeliveryMode>('TURBO');
  const [selectedScheduledWindow, setSelectedScheduledWindow] = useState<ScheduledDeliveryWindow | null>(null);
  const canScheduleBasket = !!deliveryQuote?.availableModes.scheduled;
  const headerScheduledWindow = canScheduleBasket && selectedScheduledWindow &&
    deliveryQuote?.scheduledSlots.some(slot => slot.slotId === selectedScheduledWindow.slotId &&
      slot.date === selectedScheduledWindow.date && !slot.cutoffPassed && slot.availableCapacity > 0)
    ? selectedScheduledWindow : null;
  const canChooseSchedule = !checkoutPage && canScheduleBasket && deliveryQuote?.effectiveMode === 'PROGRAMADO';
  const [isAddressModalOpen, setIsAddressModalOpen] = useState(false);
  const [initialLocationAttempt, setInitialLocationAttempt] = useState<DeviceLocationAttempt | null>(null);
  const [isScheduledModalOpen, setIsScheduledModalOpen] = useState(false);

  // Guided Onboarding Coach Mark Tour state (activates on first visit)
  const [isTourOpen, setIsTourOpen] = useState(false);

  useEffect(() => {
    if (showStorefrontAccess) return;
    try {
      if (localStorage.getItem('bolt_pets_tour_completed')) return;
    } catch {
      // The account menu can still open the tour when storage is blocked.
      return;
    }
    const timer = setTimeout(() => setIsTourOpen(true), 700);
    return () => clearTimeout(timer);
  }, [showStorefrontAccess]);

  const handleDismissTour = () => {
    setIsTourOpen(false);
    try {
      localStorage.setItem('bolt_pets_tour_completed', 'true');
    } catch {
      // Dismissal works for this visit even if the preference cannot be saved.
    }
  };

  const handleRestartTour = () => {
    setIsTourOpen(true);
  };

  // Sincronizar modalidad con cotización cuando aplica cambio automático a envío programado
  useEffect(() => {
    if (deliveryQuote) {
      const shouldBeScheduled =
        deliveryQuote.effectiveMode === 'PROGRAMADO' ||
        deliveryQuote.autoSwitchedToScheduled ||
        deliveryQuote.recommendedMode === 'PROGRAMADO' ||
        (!deliveryQuote.availableModes.turbo && !deliveryQuote.availableModes.turboDividido && deliveryQuote.availableModes.scheduled);

      if (shouldBeScheduled) {
        setSelectedDeliveryMode('PROGRAMADO');

      } else if (deliveryQuote.recommendedMode) {
        setSelectedDeliveryMode(deliveryQuote.recommendedMode);
      }
    }
  }, [deliveryQuote]);

  // Selected product detail modal
  const [detailProduct, setDetailProduct] = useState<Product | null>(null);

  // Sync path changes
  const navigateTo = (path: string, replace = false, purchase: CartReference | null = null) => {
    const state = purchase ? {directPurchase: purchase} : {};
    if (replace) window.history.replaceState(state, '', customerNavigationUrl(path));
    else window.history.pushState(state, '', customerNavigationUrl(path));
    setDirectPurchase(purchase);
    setCurrentPath(path);
    window.scrollTo({ top: 0, behavior: 'instant' });
  };

  function openCustomerProfile() {
    if (customerSession.user) window.location.assign('/cuenta');
    else setAccountAccess(customerSession.config?.registrationEnabled ? 'register' : 'login');
  }

  function openOrders() {
    if (!ordersPage) navigateTo('/pedidos');
  }

  function selectCatalogTab(tab: CustomerNavTab) {
    setCurrentTab(tab);
    setSelectedCategory('Todo');
    setSelectedBrandId(null);
    setSearchQuery('');
    setProductFilters(INITIAL_FILTER_STATE);
    if (ordersPage) navigateTo('/');
    else window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function navigateCustomerMenu(destination: CustomerDestination) {
    switch (destination) {
      case 'inicio':
        selectCatalogTab('turbo');
        break;
      case 'buscar':
        // Mount the input before focus so Safari can open the keyboard on the original tap.
        if (ordersPage) flushSync(() => navigateTo('/'));
        window.scrollTo({ top: 0, behavior: 'instant' });
        document.getElementById('catalog-text-search')?.focus({ preventScroll: true });
        break;
      case 'pedidos':
        openOrders();
        break;
      case 'ofertas':
        selectCatalogTab('ofertas');
        break;
      case 'cuenta':
        openCustomerProfile();
        break;
    }
  }

  useEffect(() => {
    const onPopState = () => {
      const path = customerNavigationPath(window.location);
      setCurrentPath(path);
      if (/^\/pedidos\/?$/.test(path)) setSelectedOrderId(selectedTrackingOrder(window.history.state));
      setDirectPurchase(readCartReference(window.history.state?.directPurchase));
    };
    window.addEventListener('popstate', onPopState);

    // Google Maps Quota Listener
    const onQuotaExceeded = (event: Event) => {
      const reason = (event as CustomEvent).detail?.reason;
      setWebMapIssue(reason === 'authorization' || reason === 'quota' ? reason : 'unavailable');
    };
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);

    // Push notification unread count listener
    const unsubscribePush = pushService.subscribe(() => {
      setUnreadNotificationsCount(pushService.getUnreadCount());
    });

    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
      unsubscribePush();
    };
  }, []);

  useEffect(()=>{const section=new URLSearchParams(window.location.search).get('cuenta');if(section==='direcciones')setIsAddressBookOpen(true);if(section==='favoritos')setCurrentTab('favoritos' as CustomerNavTab)},[]);

  // Restore references only against a successful, current server catalog response.
  useEffect(() => {
    let cancelled = false;
    void refreshCatalog();
    void api.getStores().then(loaded => {
      if (!cancelled && loaded.length) setStores(loaded);
    }).catch(() => {});
    return () => { cancelled = true; catalogRequest.current++; };
  }, [refreshCatalog]);

  useEffect(() => {
    let generation = 0;
    const reload = () => {
      const version = ++generation;
      if (isOrderHistoryOpen && !ordersPage && firstPartySessions()) setOrderHistory(null);
      api.getCustomerOrders(!!orderScope).then(loaded => {
        if (generation === version) setOrderHistory({ scope: orderScope, orders: loaded, ordersPage });
      }).catch(() => {
        if (generation === version) setOrderHistory({ scope: orderScope, orders: [], ordersPage, error: 'No pudimos consultar tus pedidos.' });
      });
    };
    reload();
    const unsubscribe = isOrderHistoryOpen || ordersPage || currentPath === '/' ? onOrdersResume(reload) : undefined;
    return () => { generation++; unsubscribe?.(); };
  }, [currentPath, isOrderHistoryOpen, ordersPage, orderScope, historyAttempt]);

  const invalidateDestination = () => {
    ++deliveryRequest.current;
    setDeliveryQuote(null);
    setSelectedScheduledWindow(null);
    setSelectedDeliveryMode('TURBO');
    setCoverageAlert(false);
    setIsScheduledModalOpen(false);
  };
  // This also handles restoration and changes made in another tab, without touching the cart.
  useEffect(()=>{invalidateDestination()},[addressBook.selectionRevision]);

  const shoppingPage = currentPath === '/' || checkoutPage;
  useEffect(() => {
    if (!shoppingPage || !destination) return;
    let cancelled = false;
    api.getAddressCoverage(destination).then(quote => {
      if (cancelled) return;
      setCoverageState({destination, quote});
      if (announcedAddress.current !== destination) {
        announcedAddress.current = destination;
        setCoverageAlert(quote.eligibilityStatus === 'OUT_OF_COVERAGE');
      }
    }).catch(() => {
      if (!cancelled) setCoverageState({destination, quote: null});
    });
    return () => { cancelled = true; };
  }, [destination, shoppingPage]);

  useEffect(() => {
    let cancelled = false;
    const seq=++deliveryRequest.current, revision=addressBook.selectionRevision;
    setDeliveryQuote(null);
    if (!destination || catalogLoading || catalogError || unavailableDeliveryItems.length) return;
    api.getDeliveryQuote({
      destination,
      items:deliveryItems.map(i=>({productId:i.product.id,quantity:i.quantity})),
      requestedMode:selectedDeliveryMode,
      scheduledWindow:selectedDeliveryMode==='PROGRAMADO'?selectedScheduledWindow || undefined:undefined,
    },stores,products).then(q=>{
      if(cancelled || seq!==deliveryRequest.current || revision!==addressStore.getSnapshot().selectionRevision) return;
      setDeliveryQuote(q);
      if(selectedScheduledWindow && !q.scheduledSlots.some(s=>s.slotId===selectedScheduledWindow.slotId && s.date===selectedScheduledWindow.date && !s.cutoffPassed && s.availableCapacity>0)) setSelectedScheduledWindow(null);
    }).catch(()=>{
      if(!cancelled && seq===deliveryRequest.current) setAddressBookMessage('No se pudo validar esta dirección. Vuelve a seleccionarla para reintentar.');
    });
    return ()=>{cancelled=true};
  },[destination,addressBook.selectionRevision,addressStore,stores,products,deliveryItems,selectedDeliveryMode,selectedScheduledWindow,catalogLoading,catalogError,unavailableDeliveryItems,setDeliveryQuote]);

  const openAddressBook = () => {setAddressBookMessage('');setIsAddressBookOpen(true)};
  const editDeliveryAddress = (saved?:SavedAddress, useCurrentLocation=false) => {
    initialLocationAttempt?.cancel();
    // Start in this user gesture, BEFORE the modal mounts or any asynchronous work.
    const attempt = useCurrentLocation ? beginDeviceLocation() : null;
    setInitialLocationAttempt(attempt);
    setEditingAddress(saved || null);
    setAddressDraft(saved || null);
    setAddressBookMessage('');
    setIsAddressBookOpen(false);
    setIsAddressModalOpen(true);
  };
  const handleConfirmAddress = (address:string,details:string,coordinates:LatLng,q:DeliveryQuote,metadata?:{name:string;isDefault:boolean;referencePhotoId?:string;saveAddress?:boolean}) => {
    const destination:AddressDestination={address,details,coordinates,referencePhotoId:metadata?.referencePhotoId,municipality:q.municipality,locality:q.locality,neighborhood:q.destination.neighborhood};
    if(editingAddress) {
      const result=addressStore.update(editingAddress.id,destination,metadata?.name || editingAddress.name,metadata?.isDefault ?? editingAddress.isDefault);
      setAddressBookMessage(result.message);
      if(!result.ok)return false;
    } else {
      invalidateDestination();
      addressStore.confirm(destination);
      if(metadata?.saveAddress){const saved=addressStore.saveCurrent(metadata.name,metadata.isDefault);if(!saved.ok){setAddressBookMessage(saved.message);return false;}}
      setAddressBookMessage('Dirección confirmada. Puedes guardarla con un nombre o continuar.');
    }
    setIsAddressBookOpen(true);
    return true;
  };

  // Cart operations
  const cartQuantities = useMemo(() => {
    const map: Record<string, number> = {};
    for (const item of cartItems) {
      map[item.product.id] = item.quantity;
    }
    return map;
  }, [cartItems]);

  const cartTotal = useMemo(() => {
    return cartItems.reduce((acc, item) => acc + (item.product.price * item.quantity), 0);
  }, [cartItems]);
  const shippingTrialTotal = protectTrial === 'solo-envio' && deliveryQuote?.shippingOnlyTrial
    ? visibleDeliveryCharges(deliveryQuote, cartTotal)?.total : undefined;

  const cartCount = useMemo(() => {
    return cartReferences.reduce((acc, item) => acc + item.quantity, 0);
  }, [cartReferences]);

  const handleAddToCart = (product: Product) => {
    if (!cartCatalog || catalogLoading || catalogError) return;
    if (!product.variantId && (product.presentaciones?.length || 0)>1) { setDetailProduct(product); return; }
    if(!product.variantId) product = saleVariant(product);
    if(!Number.isFinite(product.price) || product.price<=0) return;
    setDeliveryQuote(null);
    guestCart.add(product);
  };

  const handleUpdateQuantity = (product: Product, newQuantity: number) => {
    setDeliveryQuote(null);
    guestCart.setQuantity(productReference(product, newQuantity), Math.max(0, newQuantity));
  };

  const handleBuyNow = (product: Product, quantity: number) => {
    invalidateDestination();
    setDetailProduct(null);
    setIsCartOpen(false);
    navigateTo('/checkout', false, productReference(product, quantity));
    void refreshCatalog();
    if (!customerAddress.trim() || !customerCoordinates) openAddressBook();
  };

  const handleToggleFavorite = (product: Product) => {
    setFavorites(prev => ({
      ...prev,
      [product.id]: !prev[product.id],
    }));
  };

  const handleToggleCompare = (product: Product) => {
    setCompareProducts(prev => {
      const exists = prev.some(p => p.id === product.id);
      if (exists) {
        return prev.filter(p => p.id !== product.id);
      }
      if (prev.length >= 3) {
        setCompareLimitWarning('Puedes comparar hasta un máximo de 3 productos simultáneamente');
        setTimeout(() => setCompareLimitWarning(null), 3500);
        return prev;
      }
      return [...prev, product];
    });
  };

  const handleRemoveCompare = (productId: string) => {
    setCompareProducts(prev => prev.filter(p => p.id !== productId));
  };

  const handleClearCompare = () => {
    setCompareProducts([]);
  };

  const handleReorder = (order: Order) => {
    const current = salesCatalog(cartCatalog || []);
    for (const item of order.items) {
      const product = current.find(p => p.id === item.productId);
      // Missing historical references remain visible as unavailable; never substitute a variant.
      guestCart.add(product || ({ id: item.productId } as Product), item.quantity);
    }
    setIsCartOpen(true);
  };

  const browsing = !checkoutPage && !ordersPage && !orderRoute;
  const browsingProducts=useMemo(()=>browsing ? customerCatalog(products,currentStore) : [],[browsing,products,currentStore]);
  const brandEntries=useMemo(()=>browsingProducts.length ? catalogBrands(browsingProducts) : [],[browsingProducts]);
  const selectedBrand=brandEntries.find(entry=>entry.id===selectedBrandId);
  const openBrands=()=>{setSelectedCategory('Marcas');setSelectedBrandId(null);setCurrentTab('turbo');setSearchQuery('');setProductFilters(INITIAL_FILTER_STATE);window.scrollTo({top:0,behavior:'smooth'});};
  const selectBrand=(entry:BrandEntry)=>{setSelectedCategory('Marcas');setSelectedBrandId(entry.id);setCurrentTab('turbo');setSearchQuery('');setProductFilters(INITIAL_FILTER_STATE);window.scrollTo({top:0,behavior:'smooth'});};

  // Base products matching search query or selected tab/category
  const baseCategoryOrSearchProducts = useMemo(() => {
    let list = browsingProducts;

    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLocaleLowerCase('es');
      const brandQuery = normalizeBrand(q);
      const namedBrand = brandQuery && brandEntries.find(entry => normalizeBrand(entry.name) === brandQuery);
      list = list.filter(p =>
        p.name.toLowerCase().includes(q) ||
        (brandQuery && normalizeBrand(p.brand).includes(brandQuery)) ||
        (namedBrand && matchesBrand(p, namedBrand)) ||
        p.sku.toLowerCase().includes(q) ||
        (p.commercialCatalog && p.presentaciones?.some(v=>v.commercialListing && v.sku?.toLowerCase().includes(q))) ||
        (p.activeIngredient && p.activeIngredient.toLowerCase().includes(q)) ||
        (p.tags && p.tags.some(t => t.toLowerCase().includes(q)))
      );
    } else if (currentTab === 'favoritos') {
      list = activeCatalog(products,currentStore).filter(p => !!favorites[p.id]);
    } else if (currentTab === 'ofertas') {
      list = list.filter(p => (p.discountPercent || 0) > 0);
    } else if (selectedCategory === 'Marcas') {
      list = selectedBrand ? list.filter(p=>matchesBrand(p,selectedBrand)) : [];
    } else if (selectedCategory !== 'Todo') {
      list = list.filter(p => matchesCatalogCategory(p, selectedCategory));
    }
    return list;
  }, [products, browsingProducts, currentStore, searchQuery, currentTab, selectedCategory, selectedBrand, brandEntries, favorites]);

  // Apply advanced filters: price range, brands, weight range
  const filteredProducts = useMemo(
    () => filterCatalog(baseCategoryOrSearchProducts, productFilters),
    [baseCategoryOrSearchProducts, productFilters],
  );

  // Keep image-heavy catalogs responsive without hiding products from search or counts.
  const [visibleProductCount,setVisibleProductCount]=useState(48);
  useEffect(()=>setVisibleProductCount(48),[searchQuery,selectedCategory,selectedBrandId,currentTab,productFilters,currentStore?.id]);

  // Rails data
  const lightningDeals = useMemo(() => browsingProducts.filter(p => p.isLightningDeal || (p.discountPercent || 0) > 10), [browsingProducts]);
  const favoriteProducts = useMemo(() => products.filter(p => !!favorites[p.id]), [products, favorites]);
  const recommendedProducts = useMemo(() => browsingProducts.filter(p => p.commercialCatalog ? orderablePresentation(p,currentStore?.id) : p.rating >= 4.8), [browsingProducts,currentStore?.id]);
  const newProducts = useMemo(() => browsingProducts.filter(p => p.isNew || p.category === 'Accesorios'), [browsingProducts]);
  const reorderProducts = useMemo(() => {
    const previousProductIds = new Set(orders.flatMap(o => o.items.map(i => i.productId)));
    return products.filter(p => previousProductIds.has(p.id));
  }, [orders, products]);

  // -------------------------------------------------------------
  // RENDER: ORDER TRACKING PAGE (/pedido/:orderId)
  // -------------------------------------------------------------
  if(currentPath==='/recuperar-seguimiento')return <TrackingRecovery/>;
  if(currentPath==='/conductor')return <DriverPanel/>;
  if(currentPath==='/simulacion')return <DispatchSimulation/>;
  if (currentPath === '/demo/pedido-suba') {
    return <DemoCustomerCheckout onOrderSuccess={order => navigateTo('/pedido/' + encodeURIComponent(order.id))} />;
  }
  if(currentPath.startsWith('/simulacion/cliente/'))return <><SimulationBanner showCenterLink={false}/><OrderTracking key={currentPath} orderId={currentPath.split('/')[3]} guestOnly onBack={()=>window.location.assign('/')}/><PushNotificationBanner onNavigateToOrder={id=>window.location.assign("/simulacion/cliente/"+id)}/></>;

  if (orderRoute) {
    const orderId = orderRoute[1];
    return <>
      {photoNotice?.orderId === orderId && <p role="status" className="mx-4 my-2 rounded-xl bg-amber-50 px-4 py-2 text-sm text-amber-900">{photoNotice.message}</p>}
      <OrderConfirmationPage key={orderId} orderId={orderId} onContinue={() => navigateTo('/')} />
      <PushNotificationBanner orderId={orderId} onNavigateToOrder={(id)=>navigateTo('/pedido/'+id)} />
    </>;
  }

  // -------------------------------------------------------------
  // RENDER: MAIN CUSTOMER SHOPPING EXPERIENCE (/)
  // -------------------------------------------------------------
  if (!ordersPage && catalogLoading && cartCatalog === null && document.documentElement.dataset.boltSurface === 'cliente') {
    return <BoltLoading />;
  }
  return (
    <PresentationProvider deliveryQuote={deliveryQuote} quantities={cartQuantities} request={{destination:{address:customerAddress,details:customerAddressDetails,coordinates:customerCoordinates,...customerTerritory},items:deliveryItems.map(i=>({productId:i.product.id,quantity:i.quantity})),requestedMode:selectedDeliveryMode,scheduledWindow:selectedDeliveryMode==='PROGRAMADO' ? selectedScheduledWindow || undefined : undefined}}>
    <div className="min-h-screen bg-[#F8F9FA] pb-[calc(8rem+var(--safe-bottom))] text-slate-900">
      {showStartupStrike && <BoltReadyStrike onComplete={() => setShowStartupStrike(false)} />}
      {webMapIssue && !ordersPage && !isAddressModalOpen && (
        <div role="status" className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          Google Maps no está disponible. Puedes usar el mapa alternativo o escribir tu dirección.
        </div>
      )}

      {checkoutPage ? (
        <CheckoutModal
          isOpen
          asPage
          cargoTrialIntent={protectTrial === 'kennedy'}
          shippingOnlyIntent={protectTrial === 'solo-envio'}
          directPurchase={!!directBasket}
          onClose={() => { navigateTo('/', true); setIsCartOpen(!directBasket); }}
          cartItems={deliveryItems}
          cartBlockReason={checkoutBlockReason}
          onRefreshCatalog={() => void refreshCatalog()}
          currentStore={currentStore}
          customerAddress={customerAddress}
          customerAddressDetails={customerAddressDetails}
          referencePhotoId={addressBook.current?.referencePhotoId}
          customerCoordinates={customerCoordinates}
          deliveryQuote={deliveryQuote}
          selectedMode={selectedDeliveryMode}
          onSelectMode={setSelectedDeliveryMode}
          selectedScheduledWindow={selectedScheduledWindow}
          onSelectScheduledWindow={setSelectedScheduledWindow}
          onChangeAddress={openAddressBook}
          onOrderSuccess={(order, photoWarning) => {
            setSelectedOrderId(order.id);
            if (order.cargoTrialState || (protectTrial === 'solo-envio' && order.totals.total === KENNEDY_TRIAL_PRICE_COP && order.totals.shipping === 0)) {
              clearCargoTrialIntent();
              setTrialIntent(undefined);
              setCoverageState(undefined);
              ++deliveryRequest.current;
              setDeliveryQuote(null);
              if (protectTrial === 'solo-envio') {
                setProducts([]);
                setCartCatalog(null);
                void refreshCatalog();
              }
            }
            setPhotoNotice(photoWarning ? { orderId: order.id, message: photoWarning } : null);
            if (!directBasket) guestCart.clear();
            navigateTo('/pedido/' + encodeURIComponent(order.id), true);
          }}
        />
      ) : ordersPage ? (
        <CustomerOrdersPage activeOrders={activeOrders} activeOrderId={activeOrderId} onSelectOrder={setSelectedOrderId} loading={!currentHistory}
          error={currentHistory?.error} onRetry={() => setHistoryAttempt(n => n + 1)}
          onOpenHistory={() => setIsOrderHistoryOpen(true)} onContinueShopping={() => selectCatalogTab('turbo')} />
      ) : <>
      {/* Header */}
      <Header
        customerIdentity={customerSession.user}
        currentStore={stores.find(store => store.id === addressCoverage?.assignedStoreId) || null}
        allStores={stores}
        onSelectStore={openAddressBook}
        selectedCategory={selectedCategory}
        onSelectCategory={(cat) => {
          setSelectedCategory(cat);setSelectedBrandId(null);setSearchQuery('');
          setProductFilters(INITIAL_FILTER_STATE);setCurrentTab('turbo');
        }}
        searchQuery={searchQuery}
        onSearchChange={changeSearch}
        onOpenPhotoSearch={cartCatalog && !catalogError ? () => setIsPhotoSearchOpen(true) : undefined}
        activeOrdersCount={activeOrders.length}
        onOpenActiveOrders={openOrders}
        onOpenOrderHistory={() => setIsOrderHistoryOpen(true)}
        onOpenProfile={openCustomerProfile}
        onOpenNotifications={() => setIsNotificationCenterOpen(true)}
        unreadNotificationsCount={unreadNotificationsCount}
        totalOrdersCount={orders.length}
        customerAddress={customerAddress}
        customerAddressDetails={customerAddressDetails}
        addressCoverage={addressCoverage}
        coverageFailed={coverageFailed}
        basketQuote={cartReferences.length ? deliveryQuote : null}
        onOpenAddressModal={openAddressBook}
        onOpenSavedAddresses={openAddressBook}
        savedAddressCount={addressBook.addresses.length}
        activeAddressName={addressBook.addresses.find(a=>a.id===addressBook.current?.savedId)?.name}
        canSaveAddress={!!addressBook.current && !addressBook.current.savedId && !!addressCoverage && addressCoverage.eligibilityStatus!=='ADDRESS_NEEDS_CONFIRMATION'}
        selectedScheduledWindow={headerScheduledWindow}
        onOpenScheduledModal={canScheduleBasket ? () => setIsScheduledModalOpen(true) : undefined}
        onOpenTour={handleRestartTour}
        onOpenFavorites={() => selectCatalogTab('favoritos')}
        onOpenWishlist={() => selectCatalogTab('deseos')}
        wishlistCollectionsCount={wishlistCollections.length}
      />
      {protectTrial && <aside className="mx-auto flex max-w-7xl flex-wrap items-center gap-3 bg-amber-50 px-4 py-3 text-sm text-amber-950">
        <div className="min-w-48 flex-1">
          <p className="font-extrabold">Prueba de Rappi Cargo</p>
          {protectTrial === 'solo-envio'
            ? <p>Elige una unidad por {formatCOP(KENNEDY_TRIAL_PRICE_COP)} con envío Turbo gratis. Revisa el método de pago antes de confirmar.</p>
            : <p>Elige una unidad sin receta ni cadena de frío para entrega Turbo. Usa solo «Enviar prueba a Rappi». Si ves «Confirmar pedido», detente.</p>}
          {exitFailed && <p role="alert" className="mt-2 font-semibold">No pudimos salir de la prueba. Revisa tu conexión e inténtalo de nuevo.</p>}
        </div>
        <button type="button" disabled={exitingTrial} onClick={leaveTrial}
          className="min-h-11 rounded-xl border border-amber-800 px-3 font-bold disabled:opacity-60">
          {exitingTrial ? 'Saliendo…' : 'Salir de la prueba'}
        </button>
      </aside>}
      {!protectTrial && customerDemoCheckoutEnabled && <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
        <span className="font-medium text-slate-700">Demo privada · Checkout en efectivo por sede</span>
        <a className="inline-flex min-h-11 items-center rounded-xl bg-red-700 px-4 font-bold text-white" href="/demo/efectivo">
          Probar pedido sin cobro
        </a>
      </div>}

      {/* Main Content Container */}
      {(cartStorageWarning || catalogError || (catalogLoading && cartCount > 0) || unavailableCartItems.length > 0) && (
        <div role="status" className="mx-3 my-3 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
          {cartStorageWarning && <p>{cartStorageWarning}</p>}
          {(catalogError || (catalogLoading && cartCount > 0) || unavailableCartItems.length > 0) && <p>{cartBlockReason}</p>}
          {catalogError && <button className="mt-2 font-bold underline" onClick={() => void refreshCatalog()}>Reintentar carga del catálogo</button>}
          {unavailableCartItems.length > 0 && <button className="mt-2 font-bold underline" onClick={() => setIsCartOpen(true)}>Revisar carrito</button>}
        </div>
      )}
      <main className="max-w-7xl mx-auto px-3 sm:px-4 pl-safe pr-safe pt-3 space-y-4 pb-4">
        {currentPath === '/' && currentTab === 'turbo' && selectedCategory === 'Todo' && !hasSearch && showStorefrontAccess && (
          <nav aria-label="Acceso a Bolt Pets" className="flex items-center justify-between gap-3 rounded-2xl border border-red-100 bg-white p-2 sm:px-4">
            <p className="hidden text-sm font-semibold text-slate-700 sm:block">Guarda tus direcciones y consulta tus pedidos</p>
            <div className="flex flex-1 gap-2 text-sm font-bold sm:flex-none">
              {customerSession.config?.registrationEnabled && <button type="button" aria-haspopup="dialog" onClick={() => setAccountAccess('register')}
                className="min-h-11 flex-1 rounded-xl bg-red-700 px-3 py-2 text-white hover:bg-red-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700">Crear cuenta</button>}
              <button type="button" aria-haspopup="dialog" onClick={() => setAccountAccess('login')}
                className="min-h-11 flex-1 rounded-xl border border-red-200 px-3 py-2 text-red-800 hover:bg-red-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700">Iniciar sesión</button>
            </div>
          </nav>
        )}
        {/* If user selected Listas de Deseos tab */}
        {currentTab === 'turbo' && selectedCategory === 'Marcas' && !selectedBrandId && !hasSearch ? (
          <BrandsView entries={brandEntries} onSelect={selectBrand} loading={catalogLoading}/>
        ) : currentTab === 'deseos' && !hasSearch ? (
          <WishlistView
            collections={wishlistCollections}
            products={products}
            selectedStoreId={currentStore?.id || ''}
            cartQuantities={cartQuantities}
            onAddToCart={handleAddToCart}
            onAddCollectionToCart={handleMoveCollectionToCart}
            onRemoveItemFromCollection={handleToggleProductInCollection}
            onUpdateItemNote={handleUpdateItemNote}
            onCreateCollection={handleCreateCollection}
            onDeleteCollection={handleDeleteCollection}
            onOpenProductDetails={(p) => setDetailProduct(p)}
            onNavigateToCatalog={() => {
              setCurrentTab('turbo');
              setSelectedCategory('Todo');
            }}
          />
        ) : selectedCategory === 'Farmacia' && !hasSearch ? (
          <FarmaciaView
            products={browsingProducts}
            selectedStoreId={currentStore?.id || ''}
            cartQuantities={cartQuantities}
            onAddToCart={handleAddToCart}
            onUpdateQuantity={handleUpdateQuantity}
            favorites={favorites}
            onToggleFavorite={handleToggleFavorite}
            onOpenDetails={(p) => setDetailProduct(p)}
            onBackToHome={() => setSelectedCategory('Todo')}
            compareProducts={compareProducts}
            onToggleCompare={handleToggleCompare}
            wishlistProductIds={wishlistProductIds}
            onOpenSaveToWishlist={handleOpenSaveToWishlist}
          />
        ) : (hasSearch && !fadingHome) || currentTab === 'favoritos' || currentTab === 'ofertas' || selectedCategory !== 'Todo' ? (
          /* Filtered Results / Search Results View */
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-extrabold text-slate-900">
                {hasSearch
                  ? `Resultados para "${searchQuery}"`
                  : currentTab === 'favoritos'
                  ? 'Tus Productos Favoritos'
                  : currentTab === 'ofertas'
                  ? 'Ofertas Relámpago y Promociones'
                  : selectedCategory === 'Marcas' ? (selectedBrand?.name || 'Marca no disponible')
                  : `Categoría: ${selectedCategory}`}
              </h2>
              <span className="text-xs text-slate-500 font-semibold tabular-nums">
                {filteredProducts.length} {filteredProducts.length === 1 ? 'producto' : 'productos'}
              </span>
            </div>

            {selectedCategory==='Marcas' && <button type="button" onClick={openBrands} className="min-h-11 text-sm font-bold text-red-600 underline">Ver todas las marcas</button>}
            {/* Barra de chips de filtros activos y disparador móvil */}
            <ActiveFilterChips
              filters={productFilters}
              onChange={setProductFilters}
              onReset={() => setProductFilters(INITIAL_FILTER_STATE)}
              onOpenMobileFilters={() => setIsMobileFiltersOpen(true)}
              totalFilteredCount={filteredProducts.length}
            />

            {/* Distribución responsive: Barra lateral izquierda en escritorio + Cuadrícula de productos */}
            <div className="flex items-start gap-5">
              <SearchFilters
                filters={productFilters}
                onChange={setProductFilters}
                onReset={() => setProductFilters(INITIAL_FILTER_STATE)}
                products={baseCategoryOrSearchProducts}
                totalFilteredCount={filteredProducts.length}
                isMobileModalOpen={isMobileFiltersOpen}
                onCloseMobileModal={() => setIsMobileFiltersOpen(false)}
              />

              <div className="flex-1 min-w-0">
                {filteredProducts.length === 0 ? (
                  <div className="bg-white rounded-3xl p-8 text-center text-slate-500 border border-slate-100 space-y-3">
                    <p className="font-bold text-sm text-slate-700">No encontramos productos coincidentes con los filtros seleccionados</p>
                    <p className="text-xs text-slate-400">Prueba ajustando el rango de precio, deseleccionando alguna marca o ampliando el rango de peso.</p>
                    <button
                      type="button"
                      onClick={() => setProductFilters(INITIAL_FILTER_STATE)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl shadow-xs transition-colors cursor-pointer"
                    >
                      Restablecer filtros
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                    {filteredProducts.slice(0,visibleProductCount).map(prod => (
                      <ProductCard
                        key={prod.id}
                        product={prod}
                        quantityInCart={cartQuantities[prod.id] || 0}
                        onAddToCart={handleAddToCart}
                        onUpdateQuantity={handleUpdateQuantity}
                        isFavorite={!!favorites[prod.id]}
                        onToggleFavorite={handleToggleFavorite}
                        onOpenDetails={(p) => setDetailProduct(p)}
                        selectedStoreId={currentStore?.id || ''}
                        isCompared={compareProducts.some(p => p.id === prod.id)}
                        onToggleCompare={handleToggleCompare}
                        isInWishlist={wishlistProductIds.has(prod.id)}
                        onOpenSaveToWishlist={handleOpenSaveToWishlist}
                      />
                    ))}
                    {filteredProducts.length > visibleProductCount && <button type="button" onClick={()=>setVisibleProductCount(count=>count+48)} className="col-span-full rounded-xl border border-slate-200 bg-white p-3 font-bold text-sm text-red-700 hover:bg-red-50">Ver más productos ({Math.min(visibleProductCount,filteredProducts.length)} de {filteredProducts.length})</button>}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : currentTab === 'categorias' ? (
          /* Categorías Tab View */
          <div className="space-y-4">
            <h2 className="text-lg font-black text-slate-900">Todas las Categorías</h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
              <CategoryCollageCard
                title="Farmacia Veterinaria"
                category="Farmacia"
                count={browsingProducts.filter(p => matchesCatalogCategory(p, 'Farmacia')).length}
                products={browsingProducts.filter(p => matchesCatalogCategory(p, 'Farmacia'))}
                onSelectCategory={(cat) => setSelectedCategory(cat)}
                isSpecial={true}
              />
              <BrandsShortcut onClick={openBrands}/>
              <CategoryCollageCard
                title="Arenas Sanitarias"
                category="Arenas"
                count={products.filter(p => p.category === 'Arenas').length}
                products={products.filter(p => p.category === 'Arenas')}
                onSelectCategory={(cat) => setSelectedCategory(cat)}
              />
              <CategoryCollageCard
                title="Snacks & Golosinas"
                category="Snacks"
                count={products.filter(p => p.category === 'Snacks').length}
                products={products.filter(p => p.category === 'Snacks')}
                onSelectCategory={(cat) => setSelectedCategory(cat)}
              />
              <CategoryCollageCard
                title="Higiene & Cuidado"
                category="Higiene"
                count={products.filter(p => p.category === 'Higiene').length}
                products={products.filter(p => p.category === 'Higiene')}
                onSelectCategory={(cat) => setSelectedCategory(cat)}
              />
              <CategoryCollageCard
                title="Accesorios & Paseo"
                category="Accesorios"
                count={products.filter(p => p.category === 'Accesorios').length}
                products={products.filter(p => p.category === 'Accesorios')}
                onSelectCategory={(cat) => setSelectedCategory(cat)}
              />
            </div>
          </div>
        ) : (
          /* Turbo Home Default Feed with Horizontal Rails */
          <div ref={homeFeed} inert={fadingHome} className="min-[669px]:flex min-[669px]:items-start gap-5">
            {/* Panel izquierdo en iPhone Duo desplegado (>= 669px / 951px) */}
            <aside className="hidden min-[669px]:block w-60 lg:w-72 shrink-0 self-start sticky top-24 space-y-3.5">
              {/* Selector Rápido de Categorías */}
              <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-2.5">
                <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                  <h3 className="font-extrabold text-xs text-slate-900 uppercase tracking-wider">
                    Categorías
                  </h3>
                  <button
                    onClick={() => setCurrentTab('categorias')}
                    className="text-[11px] text-red-600 font-bold hover:underline cursor-pointer"
                  >
                    Ver todas
                  </button>
                </div>
                <div className="space-y-1">
                  {[
                    { cat: 'Farmacia', label: 'Farmacia Veterinaria', icon: '💊', count: browsingProducts.filter(p => matchesCatalogCategory(p, 'Farmacia')).length },
                    { cat: 'Marcas', label: 'Marcas', icon: '🏷️', count: new Set(brandEntries.map(entry=>entry.name)).size },
                    { cat: 'Arenas', label: 'Arenas Sanitarias', icon: '📦', count: products.filter(p => p.category === 'Arenas').length },
                    { cat: 'Snacks', label: 'Snacks & Churu', icon: '🦴', count: products.filter(p => p.category === 'Snacks').length },
                    { cat: 'Higiene', label: 'Higiene & Cuidado', icon: '🛁', count: products.filter(p => p.category === 'Higiene').length },
                    { cat: 'Accesorios', label: 'Accesorios & Paseo', icon: '🦮', count: products.filter(p => p.category === 'Accesorios').length },
                  ].map(item => (
                    <button
                      key={item.cat}
                      onClick={() => item.cat==='Marcas'?openBrands():setSelectedCategory(item.cat as MainCategory)}
                      className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-xl text-xs font-semibold text-slate-700 hover:bg-red-50 hover:text-red-700 transition cursor-pointer text-left"
                    >
                      <span className="flex items-center gap-2 truncate">
                        <span>{item.icon}</span>
                        <span className="truncate">{item.label}</span>
                      </span>
                      <span className="text-[10px] bg-slate-100 text-slate-500 font-bold px-1.5 py-0.5 rounded-md shrink-0">
                        {item.count}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Filtros avanzados en barra lateral */}
              <SearchFilters
                filters={productFilters}
                onChange={setProductFilters}
                onReset={() => setProductFilters(INITIAL_FILTER_STATE)}
                products={products}
                totalFilteredCount={filteredProducts.length}
                isMobileModalOpen={isMobileFiltersOpen}
                onCloseMobileModal={() => setIsMobileFiltersOpen(false)}
              />
            </aside>

            {/* Panel derecho: Banner, categorías en tarjetas y rails de productos */}
            <div className="flex-1 min-w-0 space-y-4">
              {/* Promotional Campaign Banner */}
              <CampaignBanner onSelectCategory={(cat) => cat==='Marcas'?openBrands():setSelectedCategory(cat)} />

            {/* Category Cards Collage Grid matching Rappi Turbo IMG_2743 */}
            <div className="space-y-2.5 pt-2">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-black text-slate-900 tracking-tight">
                  Encuentra todo en Bolt Pets
                </h3>
                <button
                  onClick={() => setCurrentTab('categorias')}
                  className="text-xs text-red-600 font-extrabold hover:underline"
                >
                  Ver todas
                </button>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <CategoryCollageCard
                  title="Farmacia Veterinaria"
                  category="Farmacia"
                  count={browsingProducts.filter(p => matchesCatalogCategory(p, 'Farmacia')).length}
                  products={browsingProducts.filter(p => matchesCatalogCategory(p, 'Farmacia'))}
                  onSelectCategory={(cat) => setSelectedCategory(cat)}
                  isSpecial={true}
                />
                <BrandsShortcut onClick={openBrands}/>
                <CategoryCollageCard
                  title="Arenas Sanitarias"
                  category="Arenas"
                  count={products.filter(p => p.category === 'Arenas').length}
                  products={products.filter(p => p.category === 'Arenas')}
                  onSelectCategory={(cat) => setSelectedCategory(cat)}
                />
                <CategoryCollageCard
                  title="Snacks & Churu"
                  category="Snacks"
                  count={products.filter(p => p.category === 'Snacks').length}
                  products={products.filter(p => p.category === 'Snacks')}
                  onSelectCategory={(cat) => setSelectedCategory(cat)}
                />
              </div>
            </div>

            {/* Rail 1: Ofertas Relámpago */}
            <div className="space-y-2.5 pt-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <span className="text-amber-500 font-black">⚡</span>
                  <h3 className="text-base font-black text-slate-900 tracking-tight">
                    Ofertas Relámpago
                  </h3>
                </div>
                <button
                  onClick={() => setCurrentTab('ofertas')}
                  className="text-xs bg-slate-100 hover:bg-slate-200 text-slate-700 px-3 py-1 rounded-full font-bold transition"
                >
                  Ver más
                </button>
              </div>

              <div className="flex gap-3 overflow-x-auto no-scrollbar pb-2 snap-x">
                {lightningDeals.slice(0,12).map(prod => (
                  <div key={prod.id} className="min-w-[170px] sm:min-w-[200px] snap-start">
                    <ProductCard
                      product={prod}
                      quantityInCart={cartQuantities[prod.id] || 0}
                      onAddToCart={handleAddToCart}
                      onUpdateQuantity={handleUpdateQuantity}
                      isFavorite={!!favorites[prod.id]}
                      onToggleFavorite={handleToggleFavorite}
                      onOpenDetails={(p) => setDetailProduct(p)}
                      selectedStoreId={currentStore?.id || ''}
                      isCompared={compareProducts.some(p => p.id === prod.id)}
                      onToggleCompare={handleToggleCompare}
                      isInWishlist={wishlistProductIds.has(prod.id)}
                      onOpenSaveToWishlist={handleOpenSaveToWishlist}
                    />
                  </div>
                ))}
              </div>
            </div>

            {/* Rail 2: Favoritos */}
            {favoriteProducts.length > 0 && (
              <div className="space-y-2.5 pt-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <span className="text-red-600 font-black">♥</span>
                    <h3 className="text-base font-black text-slate-900 tracking-tight">
                      Tus Favoritos
                    </h3>
                  </div>
                  <button
                    onClick={() => setCurrentTab('favoritos')}
                    className="text-xs bg-slate-100 hover:bg-slate-200 text-slate-700 px-3 py-1 rounded-full font-bold transition"
                  >
                    Ver más
                  </button>
                </div>

                <div className="flex gap-3 overflow-x-auto no-scrollbar pb-2 snap-x">
                  {favoriteProducts.slice(0,12).map(prod => (
                    <div key={prod.id} className="min-w-[170px] sm:min-w-[200px] snap-start">
                      <ProductCard
                        product={prod}
                        quantityInCart={cartQuantities[prod.id] || 0}
                        onAddToCart={handleAddToCart}
                        onUpdateQuantity={handleUpdateQuantity}
                        isFavorite={!!favorites[prod.id]}
                        onToggleFavorite={handleToggleFavorite}
                        onOpenDetails={(p) => setDetailProduct(p)}
                        selectedStoreId={currentStore?.id || ''}
                        isCompared={compareProducts.some(p => p.id === prod.id)}
                        onToggleCompare={handleToggleCompare}
                        isInWishlist={wishlistProductIds.has(prod.id)}
                        onOpenSaveToWishlist={handleOpenSaveToWishlist}
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Rail 3: Compra de nuevo (Only when user has previous purchases) */}
            {reorderProducts.length > 0 && (
              <div className="space-y-2.5 pt-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <span className="text-red-600 font-black">↺</span>
                    <h3 className="text-base font-black text-slate-900 tracking-tight">
                      Compra de nuevo
                    </h3>
                  </div>
                  <button
                    onClick={() => setIsOrderHistoryOpen(true)}
                    className="text-xs bg-red-50 hover:bg-red-100 text-red-700 px-3 py-1 rounded-full font-bold transition flex items-center gap-1"
                  >
                    <span>Ver historial</span>
                    <span>➔</span>
                  </button>
                </div>

                <div className="flex gap-3 overflow-x-auto no-scrollbar pb-2 snap-x">
                  {reorderProducts.slice(0,12).map(prod => (
                    <div key={prod.id} className="min-w-[170px] sm:min-w-[200px] snap-start">
                      <ProductCard
                        product={prod}
                        quantityInCart={cartQuantities[prod.id] || 0}
                        onAddToCart={handleAddToCart}
                        onUpdateQuantity={handleUpdateQuantity}
                        isFavorite={!!favorites[prod.id]}
                        onToggleFavorite={handleToggleFavorite}
                        onOpenDetails={(p) => setDetailProduct(p)}
                        selectedStoreId={currentStore?.id || ''}
                        isCompared={compareProducts.some(p => p.id === prod.id)}
                        onToggleCompare={handleToggleCompare}
                        isInWishlist={wishlistProductIds.has(prod.id)}
                        onOpenSaveToWishlist={handleOpenSaveToWishlist}
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Rail 4: Recomendados para ti */}
            <div className="space-y-2.5 pt-2">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-black text-slate-900 tracking-tight">
                  Recomendados para ti
                </h3>
                <button
                  onClick={openBrands}
                  className="text-xs bg-slate-100 hover:bg-slate-200 text-slate-700 px-3 py-1 rounded-full font-bold transition"
                >
                  Ver más
                </button>
              </div>

              <div className="flex gap-3 overflow-x-auto no-scrollbar pb-2 snap-x">
                {recommendedProducts.slice(0,12).map(prod => (
                  <div key={prod.id} className="min-w-[170px] sm:min-w-[200px] snap-start">
                    <ProductCard
                      product={prod}
                      quantityInCart={cartQuantities[prod.id] || 0}
                      onAddToCart={handleAddToCart}
                      onUpdateQuantity={handleUpdateQuantity}
                      isFavorite={!!favorites[prod.id]}
                      onToggleFavorite={handleToggleFavorite}
                      onOpenDetails={(p) => setDetailProduct(p)}
                      selectedStoreId={currentStore?.id || ''}
                      isCompared={compareProducts.some(p => p.id === prod.id)}
                      onToggleCompare={handleToggleCompare}
                      isInWishlist={wishlistProductIds.has(prod.id)}
                      onOpenSaveToWishlist={handleOpenSaveToWishlist}
                    />
                  </div>
                ))}
              </div>
            </div>

            {/* Rail 4: Novedades */}
            <div className="space-y-2.5 pt-2">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-black text-slate-900 tracking-tight">
                  Novedades en Bolt Pets
                </h3>
                <button
                  onClick={() => setSelectedCategory('Accesorios')}
                  className="text-xs bg-slate-100 hover:bg-slate-200 text-slate-700 px-3 py-1 rounded-full font-bold transition"
                >
                  Ver más
                </button>
              </div>

              <div className="flex gap-3 overflow-x-auto no-scrollbar pb-2 snap-x">
                {newProducts.slice(0,12).map(prod => (
                  <div key={prod.id} className="min-w-[170px] sm:min-w-[200px] snap-start">
                    <ProductCard
                      product={prod}
                      quantityInCart={cartQuantities[prod.id] || 0}
                      onAddToCart={handleAddToCart}
                      onUpdateQuantity={handleUpdateQuantity}
                      isFavorite={!!favorites[prod.id]}
                      onToggleFavorite={handleToggleFavorite}
                      onOpenDetails={(p) => setDetailProduct(p)}
                      selectedStoreId={currentStore?.id || ''}
                      isCompared={compareProducts.some(p => p.id === prod.id)}
                      onToggleCompare={handleToggleCompare}
                      isInWishlist={wishlistProductIds.has(prod.id)}
                      onOpenSaveToWishlist={handleOpenSaveToWishlist}
                    />
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
      </main>
      <footer className="flex justify-center px-4 pb-28 sm:pb-32">
        <a href="/legal/terminos" target="_blank" rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center rounded px-2 text-xs text-slate-600 underline underline-offset-2 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-slate-600">
          Términos y Condiciones
        </a>
      </footer>

      {isPhotoSearchOpen && (
        <ProductPhotoSearch products={products} onClose={() => setIsPhotoSearchOpen(false)}
          onOpenProduct={setDetailProduct}
          onSearchByText={() => document.getElementById('catalog-text-search')?.focus()}
        />
      )}

      {/* Product Detail Modal */}
      <ProductDetailModal
        product={detailProduct}
        onClose={() => setDetailProduct(null)}
        catalogReady={!!cartCatalog && !catalogLoading && !catalogError}
        onAddToCart={handleUpdateQuantity}
        onBuyNow={handleBuyNow}
        onConfirmAddress={openAddressBook}
        isFavorite={detailProduct ? !!favorites[detailProduct.id] : false}
        onToggleFavorite={handleToggleFavorite}
        isCompared={detailProduct ? compareProducts.some(p => p.id === detailProduct.id) : false}
        onToggleCompare={handleToggleCompare}
        isInWishlist={detailProduct ? wishlistProductIds.has(detailProduct.id) : false}
        onOpenSaveToWishlist={handleOpenSaveToWishlist}
      />

      {/* Product Compare Floating Dock */}
      <ProductCompareBar
        compareProducts={compareProducts}
        onRemoveProduct={handleRemoveCompare}
        onClearAll={handleClearCompare}
        onOpenModal={() => setIsCompareModalOpen(true)}
      />

      {/* Product Compare Matrix Modal */}
      <ProductCompareModal
        isOpen={isCompareModalOpen}
        onClose={() => setIsCompareModalOpen(false)}
        compareProducts={compareProducts}
        onRemoveProduct={handleRemoveCompare}
        onClearAll={handleClearCompare}
        cartQuantities={cartQuantities}
        onAddToCart={handleAddToCart}
        onUpdateQuantity={handleUpdateQuantity}
        selectedStoreId={currentStore?.id || ''}
      />

      {/* Compare Limit Toast Notification */}
      {compareLimitWarning && (
        <div className="fixed top-20 left-1/2 -translate-x-1/2 z-50 bg-slate-900 text-white text-xs font-bold px-4 py-2.5 rounded-2xl shadow-xl border border-slate-700 animate-in fade-in duration-200">
          ⚠️ {compareLimitWarning}
        </div>
      )}

      {/* Cart Drawer */}
      <CartDrawer
        isOpen={isCartOpen}
        onClose={() => setIsCartOpen(false)}
        cartItems={cartItems}
        onUpdateQuantity={handleUpdateQuantity}
        onClearCart={guestCart.clear}
        unavailableItems={unavailableCartItems}
        onRemoveUnavailable={ref => guestCart.setQuantity(ref, 0)}
        pendingCount={catalogLoading || catalogError ? cartCount : undefined}
        blockReason={cartBlockReason}
        deliveryQuote={deliveryQuote}
        onRefreshCatalog={() => void refreshCatalog()}
        onProceedToCheckout={async () => {
          if (cartBlockReason || !cartItems.length) return;
          if (await refreshCatalog()) {
            setIsCartOpen(false);
            navigateTo('/checkout');
            if (!customerAddress.trim() || !customerCoordinates) openAddressBook();
          }
        }}
        currentStore={currentStore}
      />
      </>}

      {!checkoutPage && !customerSession.user && accountAccess && (
        <AccountAccessDialog startMode={accountAccess} onDismiss={dismissAccountAccess} />
      )}

      <SavedAddressesModal accountSaved={!!customerSession.user} isOpen={isAddressBookOpen} onClose={()=>setIsAddressBookOpen(false)}
        addresses={addressBook.addresses} current={addressBook.current} quote={addressCoverage}
        coverageFailed={coverageFailed} canChooseSchedule={canChooseSchedule}
        warning={addressBook.warning} message={addressBookMessage}
        onAdd={()=>editDeliveryAddress()} onEdit={editDeliveryAddress}
        onUseCurrentLocation={()=>editDeliveryAddress(undefined,true)}
        onUse={id=>{invalidateDestination();setAddressBookMessage('');if(!addressStore.select(id))setAddressBookMessage('Esta dirección ya no está guardada. Selecciona otra.')}}
        onRemove={id=>{const active=addressStore.remove(id);if(active){invalidateDestination();setAddressBookMessage('Eliminaste la dirección en uso. Selecciona otra antes de confirmar el pedido.')}else setAddressBookMessage('Dirección eliminada.')}}
        onDefault={id=>{addressStore.setDefault(id);setAddressBookMessage('Dirección predeterminada actualizada. La dirección de esta compra se conserva hasta que elijas otra.')}}
        onSave={(name,isDefault)=>{const result=addressStore.saveCurrent(name,isDefault);setAddressBookMessage(result.message);return result.ok}}
        onContinue={()=>{setIsAddressBookOpen(false);if(canChooseSchedule)setIsScheduledModalOpen(true)}}
      />

      {/* Address Confirmation & Coverage Modal */}
      <AddressConfirmationModal
        isOpen={isAddressModalOpen}
        webMapIssue={webMapIssue}
        initialLocationAttempt={initialLocationAttempt}
        onClose={() => {initialLocationAttempt?.cancel();setIsAddressModalOpen(false);setIsAddressBookOpen(true)}}
        onConfirmed={()=>{setIsAddressModalOpen(false);setIsAddressBookOpen(false)}}
        currentPhotoId={addressDraft?.referencePhotoId}
        currentAddress={addressDraft?.address || ''}
        currentDetails={addressDraft?.details || ''}
        currentCoordinates={addressDraft?.coordinates}
        currentTerritory={addressDraft || undefined}
        savedAddressOptions={editingAddress || undefined}
        saveError={editingAddress ? addressBookMessage : undefined}
        onConfirmAddress={handleConfirmAddress}
        stores={stores}
      />

      {/* Scheduled Delivery Date and Slot Selection Modal */}
      <ScheduledDeliveryModal
        key={`${customerAddress}|${customerCoordinates?.lat}|${customerCoordinates?.lng}`}
        quote={deliveryQuote}
        loading={!deliveryQuote}
        isOpen={isScheduledModalOpen}
        onClose={() => setIsScheduledModalOpen(false)}
        scheduledSlots={deliveryQuote?.scheduledSlots || []}
        selectedSlotId={selectedScheduledWindow?.slotId}
        onSelectSlot={(slot) => {
          setSelectedScheduledWindow(slot);
          setSelectedDeliveryMode('PROGRAMADO');
        }}
        localityName={deliveryQuote?.locality || deliveryQuote?.municipality || 'Destino pendiente de identificar'}
        isAutoSwitched={deliveryQuote?.autoSwitchedToScheduled}
        address={customerAddress}
      />

      {/* Order History & Profile Modal */}
      <OrderHistoryModal
        isOpen={isOrderHistoryOpen}
        onClose={() => setIsOrderHistoryOpen(false)}
        orders={orders}
        error={currentHistory?.error} retry={() => setHistoryAttempt(n => n+1)}
        products={products}
        onViewOrderTracking={(orderId) => {
          setIsOrderHistoryOpen(false);
          navigateTo(`/pedido/${encodeURIComponent(orderId)}`);
        }}
        onReorder={handleReorder}
      />

      {/* Push Notification Real-Time Toast Banner */}
      <PushNotificationBanner
        orderId={ordersPage ? activeOrderId : undefined}
        notice={coverageAlert && addressCoverage?.eligibilityStatus==='OUT_OF_COVERAGE' ? {...COVERAGE_NOTICE,onDismiss:()=>setCoverageAlert(false),onAction:()=>{setCoverageAlert(false);openAddressBook()}} : undefined}
        onNavigateToOrder={(orderId) => navigateTo(`/pedido/${orderId}`)}
      />

      {/* Notification Center Modal */}
      <NotificationCenterModal
        isOpen={isNotificationCenterOpen}
        onClose={() => setIsNotificationCenterOpen(false)}
        onNavigateToOrder={(orderId) => navigateTo(`/pedido/${orderId}`)}
      />

      {!checkoutPage && <FloatingNav
        destination={ordersPage ? 'pedidos' : hasSearch ? 'buscar' : currentTab === 'ofertas' ? 'ofertas' : 'inicio'}
        onNavigate={navigateCustomerMenu}
        activeOrdersCount={activeOrders.length}
        cartLineCount={cartReferences.length}
        cartTotal={shippingTrialTotal ?? cartTotal}
        cartTotalPending={!!cartBlockReason || (protectTrial === 'solo-envio' && shippingTrialTotal === undefined)}
        onOpenCart={() => setIsCartOpen(true)}
      />}

      {/* Save to Wishlist Modal */}
      <SaveToWishlistModal
        isOpen={isSaveModalOpen}
        onClose={() => setIsSaveModalOpen(false)}
        product={saveModalProduct}
        collections={wishlistCollections}
        onToggleProductInCollection={handleToggleProductInCollection}
        onCreateCollection={handleCreateCollection}
      />

      {/* Guided Onboarding Coach Mark Tour */}
      <CoachMarkTour
        isOpen={!checkoutPage && !ordersPage && isTourOpen}
        onClose={handleDismissTour}
        onComplete={handleDismissTour}
      />
    </div>
    </PresentationProvider>
  );
}
