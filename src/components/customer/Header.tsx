import { isBoltSplitDeployment } from '../../lib/backendRequest';
import { TURBO_TERMS_URL } from '../../customer/legal';
import type { CatalogSection } from '../../lib/brandDirectory';
import { CustomerCategoryNav } from './CustomerCategoryNav';
import './TurboHeader.css';
import { COVERAGE_NOTICE } from '../../data/coverageConfig';
import React, { useEffect, useState } from 'react';
import { Search, Camera, MapPin, ChevronDown, User, ShoppingBag, ShieldCheck, Heart, Clock, X, Bell, Calendar, Compass, Bookmark, Layers, Zap } from 'lucide-react';
import type { Store, DeliveryMode, ScheduledDeliveryWindow } from '../../types';
import { DeliveryQuote } from '../../lib/deliveryService';
import { photoSearchAvailable } from '../../lib/photoSearchClient';

interface HeaderProps {
  customerIdentity?: {name:string;email:string}|null;
  currentStore: Store | null;
  allStores: Store[];
  onSelectStore: (store: Store) => void;
  selectedCategory: CatalogSection;
  onSelectCategory: (cat: CatalogSection) => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onOpenPhotoSearch?: () => void;
  activeOrdersCount: number;
  onOpenActiveOrders: () => void;
  onNavigateToOperacion?: () => void;
  onOpenOrderHistory: () => void;
  onOpenProfile: () => void;
  onOpenNotifications: () => void;
  unreadNotificationsCount?: number;
  totalOrdersCount?: number;
  isCompact?: boolean;
  customerAddress?: string;
  customerAddressDetails?: string;
  deliveryQuote?: DeliveryQuote | null;
  onOpenAddressModal?: () => void;
  onOpenSavedAddresses?: () => void;
  savedAddressCount?: number;
  activeAddressName?: string;
  canSaveAddress?: boolean;
  selectedDeliveryMode?: DeliveryMode;
  selectedScheduledWindow?: ScheduledDeliveryWindow | null;
  onOpenScheduledModal?: () => void;
  onOpenTour?: () => void;
  onOpenWishlist?: () => void;
  wishlistCollectionsCount?: number;
}

type DeliveryState = 'address' | 'checking' | 'outside' | 'scheduled' | 'turbo' | 'unavailable';

function deliveryStateFor(address: string | undefined, quote: DeliveryQuote | null | undefined, selectedMode?: DeliveryMode): DeliveryState {
  if (!address || quote?.eligibilityStatus === 'ADDRESS_NEEDS_CONFIRMATION') return 'address';
  if (!quote) return 'checking';
  if (quote.eligibilityStatus === 'OUT_OF_COVERAGE') return 'outside';
  const { turbo, turboDividido, scheduled } = quote.availableModes;
  if (scheduled && (selectedMode === 'PROGRAMADO' || quote.effectiveMode === 'PROGRAMADO' || (!turbo && !turboDividido))) return 'scheduled';
  return turbo || turboDividido ? 'turbo' : 'unavailable';
}

export const Header: React.FC<HeaderProps> = ({
  customerIdentity,
  currentStore,
  allStores,
  onSelectStore,
  selectedCategory,
  onSelectCategory,
  searchQuery,
  onSearchChange,
  onOpenPhotoSearch,
  activeOrdersCount,
  onOpenActiveOrders,
  onNavigateToOperacion,
  onOpenOrderHistory,
  onOpenProfile,
  onOpenNotifications,
  unreadNotificationsCount = 0,
  totalOrdersCount = 0,
  isCompact = false,
  customerAddress,
  customerAddressDetails,
  deliveryQuote,
  onOpenAddressModal,
  onOpenSavedAddresses, savedAddressCount=0, activeAddressName, canSaveAddress=false,
  selectedDeliveryMode,
  selectedScheduledWindow,
  onOpenScheduledModal,
  onOpenTour,
  onOpenWishlist,
  wishlistCollectionsCount = 0,
}) => {
  const [showStoreModal, setShowStoreModal] = useState(false);
  const [showAccountMenu, setShowAccountMenu] = useState(false);
  const [photoSearchEnabled, setPhotoSearchEnabled] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void photoSearchAvailable(controller.signal).then(enabled => {
      if (!controller.signal.aborted) setPhotoSearchEnabled(enabled);
    }).catch(() => {});
    return () => controller.abort();
  }, []);

  const deliveryState = deliveryStateFor(customerAddress, deliveryQuote, selectedDeliveryMode);
  const [turboActivated, setTurboActivated] = useState(false);
  useEffect(() => {
    // Refreshing a quote for the same mode should not replay the lightning.
    if (deliveryState !== 'checking') setTurboActivated(deliveryState === 'turbo');
  }, [deliveryState]);

  const formatHeaderWindow = (win: ScheduledDeliveryWindow): string => {
    let day = 'Hoy';
    if (win.dateLabel?.includes('Mañana')) {
      day = 'Mañana';
    } else if (win.dateLabel && !win.dateLabel.includes('Hoy')) {
      day = win.dateLabel.split(',')[0].trim();
    }

    let interval = win.displayWindowShort;
    if (!interval) {
      if (win.startTime === '09:00' && win.endTime === '14:00') interval = '9:00–2:00 p. m.';
      else if (win.startTime === '14:00' && win.endTime === '18:00') interval = '2:00–6:00 p. m.';
      else if (win.startTime === '18:00' && win.endTime === '22:00') interval = '6:00–10:00 p. m.';
      else interval = `${win.startTime}–${win.endTime}`;
    }

    return `${day}, ${interval}`;
  };

  const hasValidWindow = selectedScheduledWindow && deliveryQuote?.scheduledSlots.some(slot =>
    slot.slotId === selectedScheduledWindow.slotId && slot.date === selectedScheduledWindow.date &&
    slot.availableCapacity > 0 && !slot.cutoffPassed);
  const roadSeconds = deliveryQuote?.etaComponents?.roadTravelSeconds;
  const turboMinutes = deliveryState === 'turbo' && typeof roadSeconds === 'number' && Number.isFinite(roadSeconds) && roadSeconds >= 0
    ? Math.max(1, Math.ceil(roadSeconds / 60))
    : null;
  const deliveryLabels: Record<DeliveryState, string> = {
    address: 'Confirma tu dirección para ver las entregas',
    checking: 'Consultando opciones de entrega…',
    outside: COVERAGE_NOTICE.title,
    scheduled: 'Envío programado',
    turbo: turboMinutes === null ? 'Turbo disponible' : 'Turbo',
    unavailable: 'Entrega no disponible',
  };

  return (
    <>
      <header className="turbo-header sticky top-0 z-40 text-white" data-compact={isCompact}>
        <div className="turbo-header__inner">
          <div className="turbo-header__top">
            <div className="turbo-header__actions">
              {onOpenSavedAddresses && (
                <button
                  type="button"
                  onClick={onOpenSavedAddresses}
                  aria-haspopup="dialog"
                  aria-label={`${canSaveAddress ? 'Guardar dirección. ' : ''}Mis direcciones (${savedAddressCount})`}
                  title={canSaveAddress ? 'Guardar dirección' : 'Mis direcciones'}
                  className="turbo-header__icon-button"
                >
                  <MapPin aria-hidden="true" size={18} />
                  <span className="hidden sm:inline">{canSaveAddress ? 'Guardar dirección' : 'Mis direcciones'}</span>
                  <ChevronDown aria-hidden="true" className="hidden sm:block" size={13} />
                </button>
              )}
              {activeOrdersCount > 0 && (
                <button
                  onClick={onOpenActiveOrders}
                  className="turbo-header__icon-button relative"
                  title="Ver pedido en curso" aria-label={`Ver pedidos en curso (${activeOrdersCount})`}
                >
                  <Clock className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">En camino</span>
                  <span className="turbo-header__count">
                    {activeOrdersCount}
                  </span>
                </button>
              )}
            </div>

            <button type="button" className="turbo-header__brand" onClick={() => onSelectCategory('Todo')} aria-label="Bolt Pets · Volver al inicio">
              <em>Turbo</em>
              <span className="turbo-header__brand-divider" aria-hidden="true" />
              <img src="/assets/aistudio/Bolt_Pets_logo_original__1__ce47c0d5.jpg" alt="" width="28" height="28" />
              <strong>Bolt Pets</strong>
            </button>

            <div className="turbo-header__actions justify-end">
              {/* Notifications Bell */}
              <button
                onClick={onOpenNotifications}
                className="turbo-header__icon-button relative"
                  title="Centro de notificaciones" aria-label={unreadNotificationsCount ? `Notificaciones (${unreadNotificationsCount} sin leer)` : 'Centro de notificaciones'}
              >
                <Bell className="w-4 h-4" />
                {unreadNotificationsCount > 0 && (
                  <span className="turbo-header__count">
                    {unreadNotificationsCount}
                  </span>
                )}
              </button>

              {/* Account / Overflow Menu */}
              <div className="relative">
                <button
                  onClick={() => setShowAccountMenu(!showAccountMenu)}
                  className="turbo-header__icon-button"
                  title="Mi cuenta y opciones" aria-label="Mi cuenta y opciones" aria-expanded={showAccountMenu}
                >
                  <User className="w-4 h-4" />
                </button>

                {showAccountMenu && (
                  <div className="absolute right-0 mt-2 w-60 bg-white text-slate-800 rounded-3xl shadow-2xl border border-slate-100 py-2.5 z-50 text-sm">
                    <div className="px-4 py-2 border-b border-slate-100 flex items-center justify-between">
                      <div>
                        <p className="font-extrabold text-slate-900 leading-tight">{customerIdentity?.name || (customerIdentity ? 'Mi cuenta' : 'Invitado')}</p>
                        <p className="text-[11px] text-slate-500">{customerIdentity?.email || 'Explora BOLT como invitado'}</p>
                      </div>

                    </div>

                    <button
                      onClick={() => { setShowAccountMenu(false); onOpenNotifications(); }}
                      className="w-full text-left px-4 py-2.5 hover:bg-slate-50 flex items-center justify-between text-slate-700 font-semibold transition"
                    >
                      <div className="flex items-center gap-2.5">
                        <Bell className="w-4 h-4 text-red-600" />
                        <span>Notificaciones</span>
                      </div>
                      {unreadNotificationsCount > 0 && (
                        <span className="text-[10px] bg-yellow-400 text-red-950 px-2 py-0.5 rounded-full font-black">
                          {unreadNotificationsCount} nuevas
                        </span>
                      )}
                    </button>

                    <button
                      onClick={() => { setShowAccountMenu(false); onOpenOrderHistory(); }}
                      className="w-full text-left px-4 py-2.5 hover:bg-slate-50 flex items-center justify-between text-slate-700 font-semibold transition"
                    >
                      <div className="flex items-center gap-2.5">
                        <ShoppingBag className="w-4 h-4 text-red-600" />
                        <span>Historial de Pedidos</span>
                      </div>
                      <span className="text-[11px] bg-slate-100 text-slate-700 px-2 py-0.5 rounded-full font-bold">
                        {totalOrdersCount}
                      </span>
                    </button>

                    {!isBoltSplitDeployment() && <button
                      onClick={() => { setShowAccountMenu(false); onOpenProfile(); }}
                      className="w-full text-left px-4 py-2.5 hover:bg-slate-50 flex items-center gap-2.5 text-slate-700 font-semibold transition"
                    >
                      <User className="w-4 h-4 text-red-600" />
                      <span>{customerIdentity?'Mi cuenta':'Crear cuenta o iniciar sesión'}</span>
                    </button>}

                    <button
                      onClick={() => { setShowAccountMenu(false); setShowStoreModal(true); }}
                      className="w-full text-left px-4 py-2.5 hover:bg-slate-50 flex items-center gap-2.5 text-slate-700 font-semibold transition"
                    >
                      <MapPin className="w-4 h-4 text-red-600" />
                      <span>Direcciones & Sedes</span>
                    </button>

                    <button
                      onClick={() => { setShowAccountMenu(false); onSelectCategory('Todo'); }}
                      className="w-full text-left px-4 py-2.5 hover:bg-slate-50 flex items-center gap-2.5 text-slate-700 font-semibold transition"
                    >
                      <Heart className="w-4 h-4 text-red-600" />
                      <span>Mis Favoritos</span>
                    </button>

                    {onOpenWishlist && (
                      <button
                        onClick={() => { setShowAccountMenu(false); onOpenWishlist(); }}
                        className="w-full text-left px-4 py-2.5 hover:bg-slate-50 flex items-center justify-between text-slate-700 font-semibold transition"
                      >
                        <div className="flex items-center gap-2.5">
                          <Bookmark className="w-4 h-4 text-amber-500 fill-amber-500" />
                          <span>Mis Listas de Deseos</span>
                        </div>
                        {wishlistCollectionsCount > 0 && (
                          <span className="text-[11px] bg-amber-100 text-amber-900 px-2 py-0.5 rounded-full font-bold">
                            {wishlistCollectionsCount} {wishlistCollectionsCount === 1 ? 'lista' : 'listas'}
                          </span>
                        )}
                      </button>
                    )}

                    {onOpenTour && (
                      <button
                        onClick={() => { setShowAccountMenu(false); onOpenTour(); }}
                        className="w-full text-left px-4 py-2.5 hover:bg-slate-50 flex items-center gap-2.5 text-slate-700 font-semibold transition"
                      >
                        <Compass className="w-4 h-4 text-red-600" />
                        <span>Ver tour de bienvenida</span>
                      </button>
                    )}

                    <div className="border-t border-slate-100 my-1"></div>

                    {onNavigateToOperacion && (
                    <button
                      onClick={() => { setShowAccountMenu(false); onNavigateToOperacion?.(); }}
                      className="w-full text-left px-4 py-2.5 hover:bg-red-50 flex items-center gap-2.5 text-red-700 font-bold transition"
                    >
                      <ShieldCheck className="w-4 h-4 text-red-600" />
                      <span>BOLT Admin</span>
                    </button>
                    )}

                    <button
                      onClick={() => { setShowAccountMenu(false); window.location.href = '/admin'; }}
                      className="w-full text-left px-4 py-2.5 hover:bg-slate-50 flex items-center gap-2.5 text-slate-700 font-bold transition"
                    >
                      <Layers className="w-4 h-4 text-slate-600" />
                      <span>Administrador de Catálogo (/admin)</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="turbo-header__destination">
            <div className="flex flex-wrap items-center justify-center gap-x-1">
              <button
                type="button"
                className="turbo-header__delivery"
                data-delivery={deliveryState}
                aria-haspopup="dialog"
                onClick={() => {
                  if (deliveryState === 'scheduled' && onOpenScheduledModal) onOpenScheduledModal();
                  else if (onOpenAddressModal) onOpenAddressModal();
                  else setShowStoreModal(true);
                }}
              >
                <span className="turbo-header__symbol" aria-hidden="true">
                  <Zap className={`turbo-header__bolt${turboActivated ? ' is-activated' : ''}`} size={18} />
                  {deliveryState === 'scheduled' ? <Calendar size={18} /> :
                    deliveryState === 'checking' ? <Clock size={18} /> :
                    deliveryState !== 'turbo' && <MapPin size={18} />}
                </span>
                <span>{deliveryLabels[deliveryState]}</span>
                {turboMinutes !== null && <strong className="turbo-header__eta">{turboMinutes} min</strong>}
                {deliveryState === 'scheduled' && <strong className="turbo-header__window">
                  {hasValidWindow && selectedScheduledWindow ? formatHeaderWindow(selectedScheduledWindow) :
                    `${deliveryQuote?.warehouse?.customerName || deliveryQuote?.assignedStoreName || 'Sede pendiente'} · Elige día y horario`}
                </strong>}
              </button>
              {deliveryState === 'turbo' && <a href={TURBO_TERMS_URL} target="_blank" rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center rounded-lg px-2 text-xs font-semibold text-white underline focus-visible:outline-2 focus-visible:outline-yellow-300">
                Términos y condiciones
              </a>}
            </div>
            <button type="button" className="turbo-header__address" aria-haspopup="dialog"
              onClick={() => (onOpenAddressModal ? onOpenAddressModal() : setShowStoreModal(true))}>
              <MapPin size={15} aria-hidden="true" />
              <span>{customerAddress ? (
                <>{activeAddressName && `${activeAddressName} · `}{customerAddress}
                  {deliveryQuote?.detectedLocalityName && ` · ${deliveryQuote.detectedLocalityName}`}
                </>
              ) : '¿Dónde entregamos tu pedido? Ingresa tu dirección'}</span>
              <ChevronDown size={14} aria-hidden="true" />
            </button>
          </div>

          <div className="turbo-header__search" id="tour-search-bar">
            <Search size={20} aria-hidden="true" />
            <input id="catalog-text-search" type="search" aria-label="Buscar producto o marca"
              placeholder="Buscar producto o marca" value={searchQuery}
              onChange={event => onSearchChange(event.target.value)} />
            {searchQuery && <button type="button" aria-label="Borrar búsqueda" onClick={() => onSearchChange('')}>
              <X size={17} aria-hidden="true" />
            </button>}
            {photoSearchEnabled && onOpenPhotoSearch && (
              <button type="button" onClick={onOpenPhotoSearch} aria-label="Buscar por foto" title="Buscar por foto" aria-haspopup="dialog">
                <Camera size={19} aria-hidden="true" />
              </button>
            )}
          </div>

          <CustomerCategoryNav selectedCategory={selectedCategory} onSelectCategory={onSelectCategory} />
        </div>
      </header>

      {/* Store selection modal */}
      {showStoreModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-5 shadow-2xl animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h3 className="font-extrabold text-slate-900 text-lg">Selecciona tu sede en Bogotá</h3>
                <p className="text-xs text-slate-500">Elige la sede más cercana para entrega rápida</p>
              </div>
              <button
                onClick={() => setShowStoreModal(false)}
                className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-500 hover:bg-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-4 space-y-2.5">
              {allStores.map((store) => {
                const isSelected = store.id === currentStore?.id;
                const isInactive = !store.isActive;
                return (
                  <div
                    key={store.id}
                    onClick={() => {
                      if (isInactive) return;
                      onSelectStore(store);
                      setShowStoreModal(false);
                    }}
                    className={`p-3.5 rounded-2xl border-2 transition flex items-start justify-between ${
                      isInactive
                        ? 'opacity-60 bg-slate-50 border-slate-200 cursor-not-allowed'
                        : isSelected
                        ? 'border-red-600 bg-red-50/50 cursor-pointer'
                        : 'border-slate-100 hover:border-slate-200 bg-white cursor-pointer'
                    }`}
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-slate-900 text-sm">{store.name}</span>
                        {isInactive ? (
                          <span className="text-[10px] font-bold bg-slate-200 text-slate-600 px-2 py-0.5 rounded-full">
                            🚫 Inactiva
                          </span>
                        ) : store.turboEnabled ? (
                          <span className="text-[10px] font-extrabold bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full">
                            Sede con Turbo
                          </span>
                        ) : (
                          <span className="text-[10px] font-semibold bg-amber-100 text-amber-800 px-2 py-0.5 rounded-full">
                            Estándar
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-600 mt-0.5">{store.address}</p>
                      <p className="text-[11px] text-slate-400 mt-1">
                        {isInactive ? 'Sede temporalmente deshabilitada' : `Horario: ${store.schedule}`}
                      </p>
                    </div>
                    {isSelected && !isInactive && (
                      <span className="w-5 h-5 rounded-full bg-red-600 text-white flex items-center justify-center text-xs font-bold shrink-0 mt-1">
                        ✓
                      </span>
                    )}
                  </div>
                );
              })}

              <div className="mt-3 p-3 bg-slate-50 rounded-xl text-xs text-slate-500 flex items-center gap-2">
                <span className="font-bold text-slate-700">Nota:</span>
                <span>Usaquén se encuentra excluida de cobertura temporalmente.</span>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
