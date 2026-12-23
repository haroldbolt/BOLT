import { validateCargoContact, type CargoContactField } from '../../lib/cargoContact';
import { TURBO_TERMS_URL } from '../../customer/legal';
import { CheckoutAttemptNeedsReview, finishCheckout } from '../../lib/checkoutAttemptClient';
import { CheckoutAttemptReview } from './CheckoutAttemptReview';
import {deliveryStatusMessage,hasConfirmedDeliveryQuote,visibleDeliveryCharges} from '../../lib/checkoutReadiness';
import {useCustomer} from '../../customer/client';
import {EntrancePhotoPreview} from './EntrancePhotoPicker';
import {getEntrancePhoto,queueEntrancePhoto,sendPendingEntrancePhoto} from '../../lib/entrancePhotos';
import { DeliveryPlanSummary } from './DeliveryPlanSummary';
import { DeliveryMap } from './CargoTrackingView';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { 
  X, ArrowLeft, MapPin, Banknote, FileText, CheckCircle2,
  ShieldCheck, ArrowRight, Upload, Phone, User, Building,
  Edit3, Calendar, Sparkles, AlertTriangle, Truck
} from 'lucide-react';
import { CartItem, Store, PorteriaPolicy, DeliveryMode, PaymentMethod, ScheduledDeliveryWindow, Order } from '../../types';
import { DeliveryQuote, LatLng, ScheduledSlot } from '../../lib/deliveryService';
import { formatCOP } from '../../lib/formatters';
import { api } from '../../lib/api';
import { BenefitProgressBar } from './BenefitProgressBar';

interface CheckoutModalProps {
  isOpen: boolean;
  cargoTrialIntent?: boolean;
  shippingOnlyIntent?: boolean;
  demoCashReview?: boolean;
  asPage?: boolean;
  directPurchase?: boolean;
  onClose: () => void;
  cartItems: CartItem[];
  cartBlockReason?: string;
  onRefreshCatalog?: () => void;
  currentStore: Store | null;
  onOrderSuccess: (order: Order, photoWarning?: string) => void;
  referencePhotoId?: string;
  customerAddress?: string;
  customerAddressDetails?: string;
  customerCoordinates?: LatLng;
  deliveryQuote?: DeliveryQuote | null;
  onChangeAddress?: () => void;
  selectedMode?: DeliveryMode;
  onSelectMode?: (mode: DeliveryMode) => void;
  selectedScheduledWindow?: ScheduledDeliveryWindow | null;
  onSelectScheduledWindow?: (window: ScheduledDeliveryWindow) => void;
}

export const CheckoutModal: React.FC<CheckoutModalProps> = ({
  isOpen, asPage = false, demoCashReview = false, directPurchase = false, cargoTrialIntent = false, shippingOnlyIntent = false,
  onClose,
  cartItems,
  cartBlockReason, onRefreshCatalog,
  currentStore,
  onOrderSuccess,
  customerAddress, referencePhotoId,
  customerAddressDetails,
  customerCoordinates,
  deliveryQuote,
  onChangeAddress,
  selectedMode: selectedModeProp,
  onSelectMode,
  selectedScheduledWindow: selectedScheduledWindowProp,
  onSelectScheduledWindow,
}) => {
  const {user:account, config:accountConfig}=useCustomer();
  const [customerName, setCustomerName] = useState(demoCashReview ? 'Cliente de prueba' : account?.name || '');
  const [customerPhone, setCustomerPhone] = useState(demoCashReview ? '3000000000' : account?.phone || '');
  const [customerEmail, setCustomerEmail] = useState(demoCashReview ? 'checkout@rdi.invalid' : account?.email || '');
  const [address, setAddress] = useState(customerAddress ?? '');
  const [addressDetails, setAddressDetails] = useState(customerAddressDetails ?? '');
  const [porteriaPolicy, setPorteriaPolicy] = useState<PorteriaPolicy>('DEJAR_EN_PORTERIA');
  // A tip is an explicit customer choice. The first total must match the cart.
  const [selectedTip, setTip] = useState(0);
  // Once a trial is shown, refreshing a quote in this checkout must never turn
  // the same submit button into an ordinary purchase.
  const quotedTrial = deliveryQuote?.cargoOwnerTest === true;
  const quotedShippingOnly = deliveryQuote?.shippingOnlyTrial === true;
  const assumedTransfer = deliveryQuote?.assumedTransfer === true;
  const paymentMethod: PaymentMethod = assumedTransfer ? 'KENNEDY_TRIAL_TRANSFER' : 'CASH_ON_DELIVERY';
  const quotedTrialPayment = quotedShippingOnly && deliveryQuote?.confirmationToken ? paymentMethod : undefined;
  const [trialPaymentShown, setTrialPaymentShown] = useState(quotedTrialPayment);
  const [trialShown, setTrialShown] = useState(quotedTrial);
  const [shippingOnlyShown, setShippingOnlyShown] = useState(quotedShippingOnly);
  useEffect(() => {
    if (!isOpen) {
      setTrialShown(false);
      setShippingOnlyShown(false);
      setTrialPaymentShown(undefined);
      return;
    }
    if (quotedTrial || cargoTrialIntent) setTrialShown(true);
    if (quotedShippingOnly || shippingOnlyIntent || assumedTransfer) setShippingOnlyShown(true);
    if (quotedTrialPayment) setTrialPaymentShown(first => first ?? quotedTrialPayment);
  }, [isOpen, quotedTrial, quotedShippingOnly, cargoTrialIntent, shippingOnlyIntent, assumedTransfer, quotedTrialPayment]);
  const ownerTrial = cargoTrialIntent || trialShown || quotedTrial;
  const shippingOnly = shippingOnlyIntent || shippingOnlyShown || quotedShippingOnly || assumedTransfer;
  const privateTrial = ownerTrial || shippingOnly;
  const trialMismatch = ownerTrial !== quotedTrial || shippingOnly !== quotedShippingOnly || (ownerTrial && shippingOnly) ||
    (trialPaymentShown !== undefined && quotedTrialPayment !== undefined && quotedTrialPayment !== trialPaymentShown);
  const requiresCargoContact = privateTrial || !!deliveryQuote?.requiresCargoContact;
  // Cargo sends user_tip = 0. Keep both the amount shown and the submitted total aligned.
  const tip = requiresCargoContact ? 0 : selectedTip;
  const submitPending=useRef(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [reviewAttempt, setReviewAttempt] = useState<string>();
  const heading = useRef<HTMLHeadingElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const fields = useRef<Partial<Record<CargoContactField, HTMLInputElement | null>>>({});
  const [contactError, setContactError] = useState<{field: CargoContactField; error: string}>();
  const contact = requiresCargoContact
    ? validateCargoContact({name: customerName, phone: customerPhone, email: customerEmail})
    : undefined;
  const showContactProblem = (issue: {field: CargoContactField; error: string}) => {
    setContactError(issue);
    const field = fields.current[issue.field];
    field?.focus({preventScroll: true});
    field?.scrollIntoView({block:'center'});
  };
  useEffect(() => {
    if (!errorMessage) return;
    alertRef.current?.focus({preventScroll:true});
    alertRef.current?.scrollIntoView({block:'center'});
  }, [errorMessage]);
  useEffect(() => {
    if (isOpen && asPage) heading.current?.focus({ preventScroll: true });
  }, [isOpen, asPage]);

  // Delivery mode state
  const defaultMode: DeliveryMode = selectedModeProp || deliveryQuote?.recommendedMode || 'TURBO';
  const [selectedMode, setSelectedMode] = useState<DeliveryMode>(defaultMode);

  // Scheduled delivery slot state: solo mostrar franjas vigentes
  const availableSlots: ScheduledSlot[] = useMemo(() => {
    return (deliveryQuote?.scheduledSlots || []).filter(s => !s.cutoffPassed && s.availableCapacity > 0);
  }, [deliveryQuote?.scheduledSlots]);

  // Agrupar franjas por fecha para visualización limpia
  const slotsByDate = useMemo(() => {
    const map = new Map<string, { date: string; dateLabel: string; slots: ScheduledSlot[] }>();
    availableSlots.forEach(slot => {
      if (!map.has(slot.date)) {
        map.set(slot.date, {
          date: slot.date,
          dateLabel: slot.dateLabel,
          slots: [],
        });
      }
      map.get(slot.date)!.slots.push(slot);
    });
    return Array.from(map.values());
  }, [availableSlots]);

  const [checkoutActiveDate, setCheckoutActiveDate] = useState<string>('');

  useEffect(() => {
    if (slotsByDate.length > 0) {
      if (!checkoutActiveDate || !slotsByDate.some(d => d.date === checkoutActiveDate)) {
        setCheckoutActiveDate(slotsByDate[0].date);
      }
    }
  }, [slotsByDate, checkoutActiveDate]);

  const [selectedSlotId, setSelectedSlotId] = useState<string>(() => {
    if (selectedScheduledWindowProp?.slotId && availableSlots.some(s => s.slotId === selectedScheduledWindowProp.slotId)) {
      return selectedScheduledWindowProp.slotId;
    }
    return '';
  });

  // Synchronize inputs when modal opens
  useEffect(() => {
    if (isOpen) {
      setErrorMessage('');
      setContactError(undefined);
      setAddress(customerAddress ?? '');
      setAddressDetails(customerAddressDetails ?? '');
    }
  }, [isOpen, customerAddress, customerAddressDetails]);

  useEffect(() => {
    if (!isOpen) return;
    if (selectedModeProp) {
      setSelectedMode(selectedModeProp);
    } else if (deliveryQuote?.recommendedMode) {
      setSelectedMode(deliveryQuote.recommendedMode);
    }
  }, [isOpen, selectedModeProp, deliveryQuote]);

  useEffect(() => {
    if (!isOpen) return;
    if (selectedScheduledWindowProp?.slotId && availableSlots.some(s => s.slotId === selectedScheduledWindowProp.slotId)) {
      setSelectedSlotId(selectedScheduledWindowProp.slotId);
    } else {setSelectedSlotId('');}
  }, [isOpen, selectedScheduledWindowProp, availableSlots]);

  // Informative flag for veterinary medicines
  const hasPrescriptionItems = cartItems.some(i => i.product.requiresPrescription);

  const subtotal = cartItems.reduce((acc, item) => acc + (item.product.price * item.quantity), 0);
  const deliveryConfirmed=hasConfirmedDeliveryQuote(deliveryQuote);
  const grams = deliveryConfirmed ? deliveryQuote!.totalWeightGrams : 0;
  const weight = grams < 1000 ? grams + ' g'
    : (grams / 1000).toLocaleString('es-CO', {maximumFractionDigits: 3}) + ' kg';
  const visibleCharges = trialMismatch ? undefined : visibleDeliveryCharges(deliveryQuote, subtotal);
  const pricedMode=deliveryConfirmed ? deliveryQuote?.recommendedMode : visibleCharges?.mode || selectedMode;
  const serviceFee = visibleCharges?.serviceFee;
  const total = (visibleCharges?.total ?? subtotal) + (deliveryConfirmed ? tip : 0);
  const selectedSlot = availableSlots.find(s => s.slotId === selectedSlotId);
  const scheduled = selectedMode === 'PROGRAMADO';
  const plan = deliveryQuote?.transportPlan;
  const splitCash = !!plan?.feasible && plan.shipments.length > 1;
  const slotReady = !scheduled || (!!selectedSlot &&
    selectedSlot.slotId === deliveryQuote?.transportWindow?.slotId && selectedSlot.date === deliveryQuote.transportWindow.date);
  // All trial items have the same price, so a matching subtotal alone cannot identify the quoted item.
  const trialItems = plan?.shipments?.[0]?.items;
  const shippingOnlyBlocked = shippingOnly && (!visibleCharges || trialItems?.length !== 1 ||
    trialItems[0].quantity !== 1 || trialItems[0].productId !== cartItems[0]?.product.id);
  const trialBlocked = privateTrial && (trialMismatch || demoCashReview || shippingOnlyBlocked || selectedMode !== 'TURBO' ||
    deliveryQuote?.recommendedMode !== 'TURBO' || (deliveryQuote.assignedStoreId !== 'HUB_KENNEDY' && !(assumedTransfer && deliveryQuote.assignedStoreId === 'HUB_ALAMOS')) ||
    cartItems.length !== 1 || cartItems[0].quantity !== 1 || hasPrescriptionItems ||
    cartItems[0].product.temperatureColdChain);
  const canConfirmDelivery = !trialBlocked && deliveryConfirmed && !!visibleCharges && !!customerCoordinates &&
    address === customerAddress && deliveryQuote?.destination.address === address &&
    deliveryQuote.destination.coordinates?.lat === customerCoordinates.lat &&
    deliveryQuote.destination.coordinates?.lng === customerCoordinates.lng &&
    deliveryQuote.recommendedMode === selectedMode && slotReady;

  const handleSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitPending.current || reviewAttempt) return;
    if (contact?.ok === false) {
      setErrorMessage('');
      showContactProblem(contact);
      return;
    }
    setContactError(undefined);
    submitPending.current=true;
    setIsSubmitting(true);
    setErrorMessage('');

    try {
      if (!customerName.trim() || !customerPhone.trim() || !customerEmail.trim()) throw new Error('Completa tu nombre, teléfono y correo electrónico.');
      if (cartBlockReason || !cartItems.length) throw new Error(cartBlockReason || 'Tu carrito está vacío.');
      if (!customerAddress?.trim() || !customerCoordinates) throw new Error('Ingresa y confirma tu dirección antes de continuar.');
      if (trialBlocked) throw new Error('Necesitas una cotización de prueba vigente para continuar.');
      if (!canConfirmDelivery) throw new Error(deliveryQuote && !deliveryConfirmed ? deliveryStatusMessage(deliveryQuote) : 'Actualiza la disponibilidad de la entrega antes de confirmar.');
      const scheduledWindowPayload: ScheduledDeliveryWindow | undefined =
        selectedMode === 'PROGRAMADO' && selectedSlot
          ? {
              slotId: selectedSlot.slotId,
              windowId: selectedSlot.windowId,
              windowName: selectedSlot.windowName,
              date: selectedSlot.date,
              dateLabel: selectedSlot.dateLabel,
              startTime: selectedSlot.startTime,
              endTime: selectedSlot.endTime,
              displayWindow: selectedSlot.displayWindow,
              displayWindowShort: selectedSlot.displayWindowShort,
              bookingCutoffTime: selectedSlot.bookingCutoffTime,
              bookingCutoffLabel: selectedSlot.bookingCutoffLabel,
              commercialHook: selectedSlot.commercialHook,
              countdownNotice: selectedSlot.countdownNotice,
              price: selectedSlot.price,
            }
          : undefined;

      const payload = {
        confirmationToken: deliveryQuote.confirmationToken,
        ...(quotedTrial && { cargoOwnerTest: true }),
        ...(quotedShippingOnly && { shippingOnlyTrial: true }),
        // The server assigns the warehouse; no browser store choice is submitted.
        deliveryMode: selectedMode,
        scheduledWindow: scheduledWindowPayload,
        items: cartItems.map(item => ({
          productId: item.product.id,
          sku: item.product.sku,
          name: item.product.name,
          brand: item.product.brand,
          presentation: item.product.presentation,
          price: item.product.price,
          quantity: item.quantity,
          image: item.product.image,
          weightKg: item.product.weightKg,
          requiresPrescription: item.product.requiresPrescription,
        })),
        customer: {
          name: customerName.trim(),
          phone: customerPhone.trim(),
          email: customerEmail.trim(),
          isGuest: true,
        },
        deliveryAddress: {
          address,
          municipality: deliveryQuote?.municipality,
          locality: deliveryQuote?.locality,
          neighborhood: deliveryQuote?.destination.neighborhood,
          details: addressDetails,
          porteriaPolicy,
          coordinates: customerCoordinates,
        },
        paymentMethod,
        tip,
      };

      // Capture this address's image before submitting; later address edits cannot change it.
      const photo=referencePhotoId?await getEntrancePhoto(referencePhotoId):undefined;
      const newOrder = await api.createOrder(payload, demoCashReview ? 'cash-review' : undefined);
      let photoWarning: string | undefined;
      if (photo) {
        try {
          const durable = await queueEntrancePhoto(newOrder.id, photo, newOrder.deliveryAddress);
          if (!durable) photoWarning = 'Mantén esta página abierta mientras se envía la foto. El navegador no pudo guardar el reintento.';
          void sendPendingEntrancePhoto(newOrder.id).catch(() => {});
        } catch {
          photoWarning = 'Recibimos tu pedido. La foto de la entrada quedó sin adjuntar.';
        }
      } else if (referencePhotoId) {
        photoWarning = 'Recibimos tu pedido con la dirección ingresada. La foto de la entrada ya no está en este dispositivo.';
      }
      onOrderSuccess(newOrder, photoWarning);
    } catch (err: any) {
      if (err instanceof CheckoutAttemptNeedsReview) setReviewAttempt(err.requestId);
      else if (err?.contactField) showContactProblem({field:err.contactField, error:err.message});
      else if (err instanceof TypeError) setErrorMessage('No pudimos recibir la confirmación. Revisa tu conexión y vuelve a intentar.');
      else setErrorMessage(err.message || 'Error al procesar el pedido. Por favor intente de nuevo.');
    } finally {
      submitPending.current=false;
      setIsSubmitting(false);
    }
  };

  if (!isOpen) return null;
  const Container = asPage ? 'main' : 'div';
  const Heading = asPage ? 'h1' : 'h3';

  return (
    <Container aria-labelledby={asPage ? 'checkout-heading' : undefined} className={asPage
      ? 'mx-auto max-w-5xl px-3 py-5 sm:px-6 sm:py-8'
      : 'fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto'}>
      {asPage && <button type="button" onClick={onClose} disabled={isSubmitting}
        className="mb-3 inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-bold text-red-700 focus-visible:outline-2 focus-visible:outline-red-700">
        <ArrowLeft className="size-4" aria-hidden="true" /> {directPurchase ? 'Volver al catálogo' : 'Volver al carrito'}
      </button>}
      <div className={asPage ? 'rounded-3xl border border-slate-200 bg-white shadow-sm'
        : 'bg-white rounded-3xl max-w-xl min-[669px]:max-w-4xl w-full max-h-[94vh] overflow-y-auto shadow-2xl animate-in zoom-in-95 border border-slate-100'}>
        
        {/* Header */}
        <div className={asPage ? 'rounded-t-3xl border-b border-slate-100 p-5 sm:px-6'
          : 'p-4 border-b border-slate-100 flex items-center justify-between sticky top-0 bg-white/95 backdrop-blur-xs z-10'}>
          <div>
            {demoCashReview && <p className="mb-1 text-xs font-bold text-red-700">Demo · Pedido de prueba · Recaudo $0</p>}
            <div className="flex items-center gap-2">
              <Heading id={asPage ? 'checkout-heading' : undefined} ref={heading} tabIndex={asPage ? -1 : undefined}
                className={asPage ? 'text-2xl font-black tracking-tight text-slate-900 sm:text-3xl' : 'font-black text-slate-900 text-lg'}>
                {shippingOnly ? (deliveryQuote?.assignedStoreId === 'HUB_ALAMOS' ? 'Prueba de entrega en Engativá' : 'Prueba de entrega en Kennedy') : ownerTrial ? 'Prueba real de Rappi Cargo' : asPage || !deliveryConfirmed ? 'Revisa tu pedido' : selectedMode === 'PROGRAMADO'
                  ? 'Confirmar Envío Programado'
                  : selectedMode === 'TURBO_DIVIDIDO'
                  ? 'Confirmar Turbo Dividido'
                  : 'Confirmar Pedido Turbo'}
              </Heading>
            </div>
            {deliveryQuote?.warehouse && <p className="text-xs text-slate-500">
              Sede de recogida · {deliveryQuote.warehouse.customerName}{grams > 0 && ` · ${weight}`}
            </p>}
            {deliveryQuote?.warehouse?.address && <p className="text-[11px] text-slate-500 mt-1">{deliveryQuote.warehouse.address}</p>}
            {asPage && !account && accountConfig?.configured && !isSubmitting && <a href="/cuenta?volver=checkout"
              className="mt-1 inline-flex min-h-11 items-center text-sm font-bold text-red-700 underline">
              Crear cuenta o iniciar sesión
            </a>}
          </div>
          {!asPage && <button
            aria-label={demoCashReview ? 'Cambiar de sede' : 'Cerrar checkout'}
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-500 transition"
          >
            <X className="w-4 h-4" />
          </button>}
        </div>

        <form noValidate={requiresCargoContact} onSubmit={handleSubmitOrder} className="p-5 space-y-4">
          {reviewAttempt && <CheckoutAttemptReview onStartNew={() => {
            finishCheckout(reviewAttempt);
            setReviewAttempt(undefined);
          }} />}
          {errorMessage && (
            <div role="alert" ref={alertRef} tabIndex={-1}
              className="rounded-2xl border border-red-200 bg-red-50 px-4 pt-4 pb-2 text-sm font-semibold text-red-900">
              <div className="flex items-start gap-2">
                <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-red-700" />
                <span className="min-w-0 break-words">{errorMessage}</span>
              </div>
              {onRefreshCatalog && <button type="button" className="ml-6 min-h-11 font-bold text-red-700 underline"
                onClick={() => {setErrorMessage(''); onRefreshCatalog();}}>Actualizar cotización</button>}
            </div>
          )}

          <div className="grid grid-cols-1 min-[669px]:grid-cols-2 gap-5 items-start">
            {/* Columna Izquierda: Modalidad de entrega y dirección */}
            <div className="space-y-4">
              {asPage && customerCoordinates && (
                <DeliveryMap schematic={demoCashReview ? 'always' : 'fallback'}
                  origin={currentStore && deliveryQuote?.warehouse && currentStore.id === deliveryQuote.assignedStoreId
                  ? { name: deliveryQuote.warehouse.customerName, coordinates: currentStore.coordinates } : undefined}
                  destination={{ name: 'Tu dirección de entrega', coordinates: customerCoordinates }} />
              )}
              {/* Delivery Mode Selector (Turbo, Turbo Dividido, Programado) */}
              <div className="space-y-2">
                <h4 className="font-extrabold text-xs text-slate-900 flex items-center gap-1.5 uppercase tracking-wider">
                  <Truck className="w-3.5 h-3.5 text-red-600" />
                  Modo de Entrega
                </h4>

            {/* Outside Turbo coverage banner or auto-switch notification */}
            {!privateTrial && (deliveryQuote?.availableModes.scheduled && (scheduled || deliveryQuote.autoSwitchedToScheduled)) && (
              <div className="p-3.5 bg-blue-50/90 border border-blue-200 rounded-2xl text-xs text-blue-950 space-y-1">
                <p className="font-extrabold flex items-center gap-1.5 text-blue-900">
                  <Calendar className="w-4 h-4 text-blue-600 shrink-0" />
                  Para esta dirección, continuamos con envío programado. Elige cuándo recibir tu pedido
                </p>
                <p className="text-[11px] text-blue-800">
                  {deliveryQuote?.detectedLocalityName ? `Localidad: ${deliveryQuote.detectedLocalityName}. ` : ''}
                  Selecciona a continuación la fecha y franja horaria para recibir tu compra.
                </p>
              </div>
            )}

            {/* Mode selection buttons */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {/* Option: Turbo standard */}
              {deliveryQuote?.availableModes.turbo && (
                <div
                  onClick={() => {
                    setSelectedMode('TURBO');
                    onSelectMode?.('TURBO');
                  }}
                  className={`p-3 rounded-2xl border-2 cursor-pointer transition ${
                    selectedMode === 'TURBO'
                      ? 'border-red-600 bg-red-50/70 text-red-950 font-bold shadow-xs'
                      : 'border-slate-200 hover:border-slate-300 text-slate-700 bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-extrabold text-xs flex items-center gap-1 text-red-600">
                      ⚡ Entrega Turbo
                    </span>
                  </div>
                </div>
              )}

              {/* Option: Turbo with multiple verified dispatches */}
              {!privateTrial && deliveryQuote?.availableModes.turboDividido && (
                <div
                  onClick={() => {
                    setSelectedMode('TURBO_DIVIDIDO');
                    onSelectMode?.('TURBO_DIVIDIDO');
                  }}
                  className={`p-3 rounded-2xl border-2 cursor-pointer transition ${
                    selectedMode === 'TURBO_DIVIDIDO'
                      ? 'border-amber-600 bg-amber-50/80 text-amber-950 font-bold shadow-xs'
                      : 'border-slate-200 hover:border-slate-300 text-slate-700 bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-extrabold text-xs flex items-center gap-1 text-amber-700">
                      ⚡ Turbo Dividido
                    </span>
                    <span className="text-[10px] font-black bg-yellow-400 text-red-950 px-1.5 py-0.5 rounded">
                      {deliveryQuote.turboDividido?.shipmentCount} entregas
                    </span>
                  </div>
                </div>
              )}

              {/* Option: Envío Programado */}
              {!privateTrial && deliveryQuote?.availableModes.scheduled && (
                <div
                  onClick={() => {
                    setSelectedMode('PROGRAMADO');
                    onSelectMode?.('PROGRAMADO');
                  }}
                  className={`p-3 rounded-2xl border-2 cursor-pointer transition ${
                    selectedMode === 'PROGRAMADO'
                      ? 'border-blue-600 bg-blue-50/80 text-blue-950 font-bold shadow-xs'
                      : 'border-slate-200 hover:border-slate-300 text-slate-700 bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-extrabold text-xs flex items-center gap-1 text-blue-700">
                      📅 Envío Programado
                    </span>
                    <span className="text-[10px] font-bold bg-blue-100 text-blue-800 px-1.5 py-0.5 rounded">
                      Elige Franja
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1">
                    Recibe tu compra en fecha y franja horaria preferida en Bogotá.
                  </p>
                </div>
              )}
            </div>

            <DeliveryPlanSummary quote={deliveryQuote} onRefresh={onRefreshCatalog} />

            {/* Scheduled Slot Picker */}
            {!privateTrial && scheduled && deliveryQuote?.availableModes.scheduled && (
              <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-extrabold text-slate-800 flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-blue-600" />
                    <span>Selecciona la franja oficial de entrega:</span>
                  </label>
                  <span className="text-[10px] text-slate-500 font-semibold">Hora de Bogotá (COT)</span>
                </div>

                {/* Selector de días disponibles */}
                {slotsByDate.length > 1 && (
                  <div className="flex gap-1.5 overflow-x-auto pb-1 no-scrollbar">
                    {slotsByDate.map(d => {
                      const isCurrent = checkoutActiveDate === d.date;
                      return (
                        <button
                          key={d.date}
                          type="button"
                          onClick={() => setCheckoutActiveDate(d.date)}
                          className={`px-3 py-1 rounded-xl text-xs font-bold transition border ${
                            isCurrent
                              ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                          }`}
                        >
                          {d.dateLabel.split(',')[0]}
                        </button>
                      );
                    })}
                  </div>
                )}

                {availableSlots.length === 0 ? (
                  <div className="p-3 bg-amber-50 rounded-xl border border-amber-200 text-xs text-amber-900">
                    Las franjas de entrega para hoy ya cerraron su horario de corte. Por favor consulta las opciones disponibles para mañana.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-2">
                    {availableSlots
                      .filter(slot => !checkoutActiveDate || slot.date === checkoutActiveDate)
                      .map(slot => {
                        const isSelected = selectedSlotId === slot.slotId;
                        return (
                          <div
                            key={slot.slotId}
                            onClick={() => {
                              setSelectedSlotId(slot.slotId);
                              onSelectScheduledWindow?.(slot);
                            }}
                            className={`p-3 rounded-2xl border-2 text-left cursor-pointer transition ${
                              isSelected
                                ? 'border-blue-600 bg-blue-50/90 text-blue-950 font-bold shadow-xs'
                                : 'border-slate-200 bg-white hover:border-slate-300 text-slate-700'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <div className="flex items-center gap-2">
                                  <span className="font-extrabold text-xs text-slate-900">
                                    {slot.windowName} ({slot.displayWindow})
                                  </span>
                                  <span className="text-[10px] font-bold bg-blue-100 text-blue-800 px-1.5 py-0.2 rounded-md">
                                    {slot.dateLabel}
                                  </span>
                                </div>
                                <p className="text-[11px] text-blue-950/80 font-medium mt-1">
                                  {slot.commercialHook}
                                </p>
                              </div>
                              <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200 shrink-0">
                                {slot.availableCapacity} cupos
                              </span>
                            </div>

                            {slot.countdownNotice && (
                              <div className="mt-2 text-[10px] font-extrabold text-amber-900 bg-amber-100/90 border border-amber-300 px-2.5 py-1 rounded-xl inline-flex items-center gap-1.5 animate-pulse">
                                <span>{slot.countdownNotice}</span>
                              </div>
                            )}
                          </div>
                        );
                      })}
                  </div>
                )}

                {selectedSlot && (
                  <p className="text-[11px] text-blue-900 font-semibold pt-1">
                    ✓ Entrega programada para <strong>{selectedSlot.windowName} ({selectedSlot.displayWindow})</strong> · <strong>{selectedSlot.dateLabel}</strong>.
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Delivery Address & Portería Policy */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="font-extrabold text-xs text-slate-900 flex items-center gap-1.5 uppercase tracking-wider">
                <MapPin className="w-3.5 h-3.5 text-red-600" />
                Dirección de Entrega
              </h4>
              {onChangeAddress && (
                <button
                  type="button"
                  onClick={onChangeAddress}
                  className="text-[11px] font-bold text-red-600 hover:text-red-700 flex items-center gap-1"
                >
                  <Edit3 className="w-3 h-3" />
                  Cambiar en mapa
                </button>
              )}
            </div>

            <input
              type="text"
              placeholder="Ingresa y confirma tu dirección de entrega"
              value={address}
              readOnly
              onClick={onChangeAddress}
              required
              className="w-full text-xs font-medium bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-red-500"
            />
            <input
              type="text"
              placeholder="Detalles (Apto, Torre, Conjunto)"
              value={addressDetails}
              onChange={e => setAddressDetails(e.target.value)}
              className="w-full text-xs font-medium bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-red-500"
            />

            {/* Portería options */}
            <div className="pt-1">
              <label className="text-[11px] font-bold text-slate-700 block mb-1.5">
                Política de entrega en conjunto / edificio:
              </label>
              <div className="grid grid-cols-3 gap-2 text-xs">
                {[
                  { id: 'DEJAR_EN_PORTERIA', label: 'Dejar en portería' },
                  { id: 'SUBIR_A_PUERTA', label: 'Subir al apto' },
                  { id: 'LLAMAR_AL_LLEGAR', label: 'Llamar al llegar' },
                ].map(p => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setPorteriaPolicy(p.id as PorteriaPolicy)}
                    className={`py-2 px-2 rounded-xl border text-center font-bold text-[11px] transition ${
                      porteriaPolicy === p.id
                        ? 'border-red-600 bg-red-50 text-red-700'
                        : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Aviso informativo de uso veterinario responsable */}
          {hasPrescriptionItems && (
            <div className="p-3.5 bg-blue-50/80 border border-blue-200 rounded-2xl flex items-start gap-2.5 text-xs text-blue-900">
              <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-extrabold text-[11px] text-blue-950">Medicamento Veterinario Especializado</p>
                <p className="text-[11px] text-blue-700 leading-relaxed mt-0.5">
                  Compra directa sin adjuntar archivos ni recetas. Administra este medicamento siguiendo siempre las recomendaciones y dosificación de tu médico veterinario.
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Columna Derecha: Contacto, Pago, Propina y Resumen */}
        <div className="space-y-4">
          {/* Customer Contact Info */}
          <div className="space-y-2">
            <h4 className="font-extrabold text-xs text-slate-900 flex items-center gap-1.5 uppercase tracking-wider">
              <User className="w-3.5 h-3.5 text-red-600" />
              Datos de Contacto
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {([
                ['name', 'Nombre completo', 'Nombre y apellido', 'text', 'name', customerName, setCustomerName],
                ['phone', 'Teléfono móvil', 'Celular de 10 dígitos', 'tel', 'tel', customerPhone, setCustomerPhone],
                ['email', 'Correo electrónico', 'Correo electrónico', 'email', 'email', customerEmail, setCustomerEmail],
              ] as const).map(([field, label, placeholder, type, autoComplete, value, setValue]) => {
                const issue = contactError?.field === field ? contactError.error : undefined;
                return <div key={field} className={field === 'email' ? 'sm:col-span-2' : ''}>
                  <input
                    type={type} autoComplete={autoComplete} aria-label={label} required
                    placeholder={placeholder} value={value}
                    ref={el => { fields.current[field] = el; }}
                    aria-invalid={!!issue} aria-describedby={issue ? 'error-' + field : undefined}
                    onChange={event => {
                      setValue(event.target.value);
                      if (issue) setContactError(undefined);
                    }}
                    className="min-h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-base font-medium text-slate-900 outline-none focus:ring-2 focus:ring-red-500 aria-invalid:border-red-600 sm:text-sm"
                  />
                  {issue && <p id={'error-' + field} role="alert" className="mt-1.5 text-sm font-semibold text-red-800">{issue}</p>}
                </div>;
              })}
            </div>
          </div>

          {referencePhotoId&&<div className="p-3 border rounded-xl space-y-2"><h4 className="font-bold text-sm">Foto de la entrada</h4><EntrancePhotoPreview photoId={referencePhotoId}/><p className="text-xs text-slate-500">Se enviará con este pedido al confirmarlo.</p></div>}

          {/* Driver Tip */}
          {deliveryConfirmed && !requiresCargoContact && <div>
            <label className="text-[11px] font-bold text-slate-700 block mb-1">
              Propina voluntaria para el repartidor:
            </label>
            <div className="flex gap-2 text-xs">
              {[0, 2000, 5000, 10000].map(amt => (
                <button
                  key={amt}
                  type="button"
                  onClick={() => setTip(amt)}
                  className={`flex-1 py-1.5 rounded-xl border font-bold transition text-xs ${
                    tip === amt
                      ? 'border-red-600 bg-red-50 text-red-700'
                      : 'border-slate-200 text-slate-600 hover:border-slate-300'
                  }`}
                >
                  {amt === 0 ? '$0' : formatCOP(amt)}
                </button>
              ))}
            </div>
          </div>}

          {/* Dynamic Free Shipping Benefit relocated to Checkout */}
          {deliveryConfirmed && !privateTrial && deliveryQuote?.charges && !deliveryQuote.charges.externalShipping &&
            <div className="pt-1">
              <BenefitProgressBar subtotal={subtotal} threshold={deliveryQuote.charges.freeShippingFrom} />
            </div>}
          {/* Breakdown and Submit */}
          <div className="bg-slate-50 p-4 rounded-2xl space-y-2 border border-slate-100 text-xs text-slate-600">
            {(directPurchase || shippingOnly) && cartItems.length > 0 && (
              <ul aria-label="Productos del pedido" className="space-y-2 border-b border-slate-200 pb-2">
                {cartItems.map(({product, quantity}) => (
                  <li key={product.id} className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-bold text-slate-900">{product.name}</p>
                      <p>{quantity} × {product.presentation}</p>
                    </div>
                    <span className="shrink-0 font-bold text-slate-900">{formatCOP(product.price * quantity)}</span>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex justify-between">
              <span>Subtotal:</span>
              <span className="font-bold text-slate-900">{formatCOP(subtotal)}</span>
            </div>
            <div className="flex justify-between">
              <span>Envío ({pricedMode === 'PROGRAMADO' ? 'Programado' : pricedMode === 'TURBO_DIVIDIDO' ? 'Turbo Dividido' : 'Turbo'}):</span>
              <span className="font-bold text-emerald-600">{!visibleCharges?'Por confirmar':visibleCharges.shipping === 0 ? 'Envío gratis' : formatCOP(visibleCharges.shipping)}</span>
            </div>
            <div className="flex justify-between">
              <span>Tarifa de servicio:</span>
              <span className="font-bold text-slate-900">{serviceFee===undefined?'Por confirmar':serviceFee===0?'¡GRATIS!':formatCOP(serviceFee)}</span>
            </div>
            {deliveryConfirmed && tip > 0 && (
              <div className="flex justify-between">
                <span>Propina repartidor:</span>
                <span className="font-bold text-slate-900">{formatCOP(tip)}</span>
              </div>
            )}
            <div className="border-t border-slate-200 pt-2 flex justify-between text-base font-black text-slate-900">
              <span>{demoCashReview ? 'Total de prueba:' : deliveryConfirmed ? 'Total final:' : 'Total estimado:'}</span>
              <span className="text-red-600">{visibleCharges?formatCOP(total):'Por confirmar'}</span>
            </div>
          </div>

          {(!shippingOnly || !trialBlocked) && <fieldset className="min-w-0 space-y-2">
            <legend className="mb-2 flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-slate-900">
              <Banknote className="h-3.5 w-3.5 text-red-600" aria-hidden="true" /> Método de pago
            </legend>
            <label className="flex min-h-11 items-center gap-2.5 rounded-2xl border border-red-200 bg-red-50 p-3 text-sm font-bold text-red-900">
              <input type="radio" name="paymentMethod" value={paymentMethod} checked readOnly className="accent-red-600" />
              {assumedTransfer ? `Transferencia de prueba · ${formatCOP(0)} al recibir`
                : asPage ? 'Pagas en efectivo al recibir' : 'Efectivo contra entrega'}
            </label>
            {assumedTransfer && <p className="text-sm text-slate-700">
              Para esta prueba damos por recibidos {formatCOP(total)} sin verificación bancaria. No hagas una transferencia.
            </p>}
            {!assumedTransfer && deliveryConfirmed && splitCash && <div className="rounded-xl bg-amber-50 p-2 text-xs text-amber-900">
              {asPage ? 'Cada repartidor cobrará el monto correspondiente a su entrega.'
                : '💵 Al pagar contra entrega en pedido dividido, cada repartidor cobrará el monto proporcional de su envío correspondiente al entregártelo.'}
              {visibleCharges && !tip && deliveryQuote?.turboDividido?.shipments.length === plan.shipments.length &&
                deliveryQuote.turboDividido.shipments.reduce((sum,leg)=>sum+leg.cashToCollect,0)===total &&
                <ol aria-label="Efectivo por entrega" className="mt-2 space-y-1">
                  {deliveryQuote.turboDividido.shipments.map(leg=>
                    <li key={leg.shipmentId} className="flex justify-between gap-2">
                      <span>Entrega {leg.shipmentIndex}</span><strong>{formatCOP(leg.cashToCollect)}</strong>
                    </li>)}
                </ol>}
            </div>}
            {asPage && !shippingOnly && <p className="text-xs text-slate-600">Próximamente podrás pagar en línea con Wompi.</p>}
          </fieldset>}

          {shippingOnly && <div id="shipping-only-notice" role="status" className="space-y-1 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-800">
            {trialBlocked ? <p className="font-bold">{!deliveryQuote
              ? 'Verificando la cotización de prueba…'
              : trialMismatch
              ? 'La prueba de envío está bloqueada. Vuelve a la tienda y revisa tu acceso.'
              : 'Verifica la cotización para una unidad con entrega Turbo.'}</p>
              : <>
                <p className="font-bold">Entrega real con Rappi Cargo</p>
                <p>{!assumedTransfer && `Pagas ${formatCOP(total)} en efectivo al recibir. `}{deliveryQuote?.cargoDuringPreparation
                  ? 'Al confirmar, BOLT solicitará un repartidor mientras la sede prepara tu pedido. Podrás seguirlo aquí cuando Rappi active el enlace.'
                  : 'Kennedy revisará el paquete antes de pedir un repartidor.'} El pedido no se cancelará automáticamente.</p>
              </>}
          </div>}
          {ownerTrial && !shippingOnly && <div id="cargo-trial-warning" role="status" className="space-y-2 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
            <p className="flex items-center gap-2 font-extrabold"><AlertTriangle className="size-5 shrink-0" aria-hidden="true" />Se creará una orden real en Rappi Cargo</p>
            <p>BOLT solicitará la cancelación cuando el estado de la orden lo permita. Puede haber cargos. Si el repartidor ya recogió el paquete, Rappi podría rechazar la cancelación.</p>
            <p>Solo Turbo desde Kennedy, una unidad sin receta ni cadena de frío. Sin propina.</p>
            {trialBlocked && <p className="font-bold">{!deliveryQuote
              ? 'Verificando la cotización de prueba…'
              : !quotedTrial
              ? 'La prueba está bloqueada. Vuelve a la tienda para abrir tu invitación o salir de la prueba.'
              : 'Revisa la modalidad, la sede y el producto antes de enviar la prueba.'}</p>}
          </div>}
          {!privateTrial && deliveryQuote?.cargoDuringPreparation && !scheduled && canConfirmDelivery && !cartBlockReason && (
            <p role="status" className="text-sm font-medium text-slate-700">
              Al confirmar, BOLT solicitará un repartidor de Rappi Cargo mientras la sede prepara tu pedido.
            </p>
          )}
          {cartBlockReason && <p role="status" className="text-sm text-amber-800">{cartBlockReason} {demoCashReview && <button type="button" className="font-bold underline" onClick={onRefreshCatalog}>Actualizar cotización</button>}</p>}
          {asPage && !cartBlockReason && !cartItems.length && <p role="status" className="text-sm text-slate-700">Tu carrito está vacío.</p>}
          {!privateTrial && scheduled && deliveryQuote?.availableModes.scheduled && !selectedSlot && <p className="text-sm text-slate-700">Selecciona una franja para continuar.</p>}
          <button
            type="submit"
            aria-describedby={shippingOnly ? 'shipping-only-notice' : ownerTrial ? 'cargo-trial-warning' : undefined}
            disabled={isSubmitting || !!reviewAttempt || !canConfirmDelivery || !!cartBlockReason || !cartItems.length}
            className="w-full bg-red-600 hover:bg-red-700 disabled:bg-slate-400 text-white font-black py-4 rounded-2xl text-sm flex items-center justify-center gap-2 shadow-lg shadow-red-500/30 transition active:scale-98 disabled:cursor-not-allowed"
          >
            {isSubmitting ? (
              <span>{ownerTrial ? 'Enviando prueba…' : 'Confirmando pedido…'}</span>
            ) : (
              <>
                <span>{shippingOnly ? (trialBlocked ? 'Revisar cotización' : `Confirmar pedido por ${formatCOP(total)}`) : ownerTrial ? 'Enviar prueba a Rappi' : 'Confirmar pedido'}</span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
          <p className="text-center">
            <a href={TURBO_TERMS_URL} target="_blank" rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center rounded px-2 text-xs text-slate-600 underline underline-offset-2 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-slate-600">
              Términos y Condiciones
            </a>
          </p>
        </div>
      </div>
    </form>
      </div>
    </Container>
  );
};
