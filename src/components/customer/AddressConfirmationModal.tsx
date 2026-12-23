import {useCustomer} from '../../customer/client';
import {COVERAGE_MUNICIPALITIES, coverageMunicipality, normalizeTerritoryString} from '../../data/coverageConfig';
import type {AddressSearchCandidate} from '../../lib/addressSearch';
import {EntrancePhotoPicker} from './EntrancePhotoPicker';
import { TERRITORY_OPTIONS } from '../../lib/territoryConfig';
import { AddressTerritory, validDestinationCoordinates } from '../../lib/addressGeography';
import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {AddressStreetMap} from './AddressStreetMap';
import {useGoogleMapsConfig} from './GoogleMapsConfig';
import {OpenStreetAddressMap} from './OpenStreetAddressMap';
import { APIProvider, APILoadingStatus, useApiLoadingStatus } from '@vis.gl/react-google-maps';
import { 
  MapPin, X, CheckCircle2, AlertTriangle,
  Search, ChevronRight, Calendar, Info, Compass, Sparkles, Navigation, Loader2
} from 'lucide-react';
import { DeliveryQuote, LatLng, DELIVERY_CONFIG, TURBO_ALLOWED_LOCALITIES, haversine } from '../../lib/deliveryService';
import { api, ReverseGeocodeError } from '../../lib/api';
import type { Store } from '../../types';
import { DeviceLocationRequest, DeviceLocationError, beginDeviceLocation, type DeviceLocationAttempt, type DeviceLocationFailure } from '../../lib/deviceLocation';
import { CurrentLocationAction } from './CurrentLocationAction';

type WebMapIssue = 'authorization' | 'quota' | 'unavailable';
function DeliveryMapAvailability({fallback, children}: {fallback: React.ReactNode; children: React.ReactNode}) {
  const status = useApiLoadingStatus();
  const [timedOut, setTimedOut] = useState(false);
  const failed = status === APILoadingStatus.AUTH_FAILURE || status === APILoadingStatus.FAILED;
  useEffect(() => {
    if (failed || status === APILoadingStatus.LOADED) return;
    const timer = window.setTimeout(() => setTimedOut(true), 12_000);
    return () => window.clearTimeout(timer);
  }, [failed, status]);
  if (failed || timedOut) return <>{fallback}</>;
  if (status === APILoadingStatus.LOADED) return <>{children}</>;
  return <p role="status" className="p-4 text-sm text-slate-600">Cargando el mapa…</p>;
}
type PointSource = 'gps' | 'pin';
// Match the nearby-plate search radius. Measure from the chosen address, not the last drag.
const PIN_ADJUSTMENT_METERS = 25;

interface AddressConfirmationModalProps {
  isOpen: boolean;
  webMapIssue?: WebMapIssue | null;
  initialLocationAttempt?: DeviceLocationAttempt | null;
  onClose: () => void;
  onConfirmed?: () => void;
  currentPhotoId?: string;
  currentAddress: string;
  currentDetails: string;
  currentCoordinates?: LatLng;
  currentTerritory?: AddressTerritory;
  onConfirmAddress: (address: string, details: string, coordinates: LatLng, quote: DeliveryQuote, metadata?: {name:string;isDefault:boolean;referencePhotoId?:string;saveAddress?:boolean}) => boolean | void;
  savedAddressOptions?: {name:string;isDefault:boolean};
  saveError?: string;
  stores: Store[];
}

/**
 * Limpia y normaliza cadenas de dirección de Bogotá obtenidas de Google Maps Geocoder
 */
function formatCleanBogotaAddress(raw: string): string {
  if (!raw) return '';
  let cleaned = raw
    .replace(/,\s*Bogotá,\s*D\.C\.,\s*Bogotá,\s*Bogotá,\s*D\.C\./gi, ', Bogotá')
    .replace(/,\s*Bogotá,\s*D\.C\./gi, ', Bogotá')
    .replace(/,\s*Cundinamarca/gi, '')
    .trim();
  return cleaned;
}

export const AddressConfirmationModal: React.FC<AddressConfirmationModalProps> = ({
  isOpen,
  initialLocationAttempt = null, webMapIssue,
  onClose, onConfirmed, currentPhotoId,
  currentAddress,
  currentDetails,
  currentCoordinates,
  currentTerritory,
  onConfirmAddress,
  savedAddressOptions, saveError,
  stores,
}) => {
  const {user:accountCustomer}=useCustomer();
  const [photoId,setPhotoId]=useState<string|undefined>(currentPhotoId);
  const [saveAddress,setSaveAddress]=useState(false);
  const [photoNotice,setPhotoNotice]=useState('');
  const detachPhoto=()=>{if(photoId)setPhotoNotice('Cambiaste el destino. Agrega una foto de esta entrada si lo deseas.');setPhotoId(undefined)};
  const [savedName,setSavedName]=useState(savedAddressOptions?.name || '');
  const [savedDefault,setSavedDefault]=useState(savedAddressOptions?.isDefault || false);
  const [addressInput, setAddressInput] = useState(currentAddress ?? '');
  const [municipalityInput,setMunicipalityInput]=useState(currentTerritory?.municipality || '');
  const [otherMunicipality,setOtherMunicipality]=useState(!!currentTerritory?.municipality && !coverageMunicipality(currentTerritory.municipality));
  const [addressCandidates,setAddressCandidates]=useState<AddressSearchCandidate[]>([]);
  const [searchMessage,setSearchMessage]=useState('');
  const [locatedAddress,setLocatedAddress]=useState('');
  const [locationAge,setLocationAge]=useState<number|null>(null);
  const [detailsInput, setDetailsInput] = useState(currentDetails ?? '');
  const [pinCoordinates, setPinCoordinates] = useState<Partial<LatLng>>(currentCoordinates ?? {});
  const destinationPoint = validDestinationCoordinates(pinCoordinates) ? pinCoordinates : null;
  const [territory, setTerritory] = useState<AddressTerritory>(currentTerritory ?? {});
  const requestSeq = useRef(0);
  const [quote, setQuote] = useState<DeliveryQuote | null>(null);
  const [isEvaluating, setIsEvaluating] = useState(false);
  const [isGeocoding, setIsGeocoding] = useState(false);
  const [isReverseGeocoding, setIsReverseGeocoding] = useState(false);
  // A visible marker from the previous address may guide editing, but cannot authorize this draft.
  const [pointState, setPointState] = useState<'reference' | 'selected' | 'review' | 'verified'>(
    currentAddress?.trim() && validDestinationCoordinates(currentCoordinates) ? 'verified' : 'reference'
  );
  const isAddressSynced = pointState === 'verified';
  const isPreviousPoint = !!destinationPoint && pointState === 'reference';
  // Only a fresh pin/GPS lookup can enter review. A saved or superseded point never can.
  const reviewingPoint = pointState === 'review' && !!destinationPoint;
  const chosenAddressPoint = useRef<LatLng | null>(null);
  const [suggestion, setSuggestion] = useState<{address:string; fromCadastre:boolean} | null>(null);
  const differentStreet = !!suggestion && !!addressInput.trim() && addressInput.trim() !== suggestion.address.trim();
  const needsStreetNumber = reviewingPoint && (addressInput.match(/\d+/g) ?? []).length < 2;
  const [reverseFailure, setReverseFailure] = useState<{source:PointSource; error:ReverseGeocodeError} | null>(null);
  const [geocodeError, setGeocodeError] = useState<string | null>(null);
  const [showBreakdown, setShowBreakdown] = useState(false);
  const [isLocating, setIsLocating] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [locationErrorKind, setLocationErrorKind] = useState<DeviceLocationFailure | null>(null);
  const canValidatePoint = !!addressInput.trim() && !needsStreetNumber && !!destinationPoint && pointState !== 'reference'
    && !isGeocoding && !isReverseGeocoding && !isLocating;
  const addressInputRef = useRef<HTMLInputElement>(null);
  const activeLocationAttempt = useRef<DeviceLocationAttempt | null>(null);
  const [locationAccuracy, setLocationAccuracy] = useState<number | null>(null);
  const deviceLocationRef = useRef<DeviceLocationRequest | null>(null);
  if (!deviceLocationRef.current) deviceLocationRef.current = new DeviceLocationRequest();
  const locationSeq = useRef(0);
  const locationPending = useRef(false);

  const cancelDeviceLocation = (preserveInitial = false) => {
    if (!preserveInitial || activeLocationAttempt.current !== initialLocationAttempt) activeLocationAttempt.current?.cancel();
    activeLocationAttempt.current = null;
    ++locationSeq.current;
    deviceLocationRef.current?.cancel();
    locationPending.current = false;
    setIsLocating(false); setLocationError(null); setLocationErrorKind(null); setLocationAccuracy(null); setLocationAge(null);
  };

  const debounceTimeoutRef = useRef<any>(null);
  const reverseGeocodeReqSeqRef = useRef<number>(0);

  const maps = useGoogleMapsConfig();

  // Request authoritative quote from backend
  const evaluateAddressQuote = useCallback(async (coords: Partial<LatLng>, addr: string, geo: AddressTerritory = {}) => {
    const seq = ++requestSeq.current;
    setQuote(null);
    if (!addr.trim() || !validDestinationCoordinates(coords)) { setIsEvaluating(false); return; }
    setIsEvaluating(true);
    try {
      const q = await api.getAddressCoverage({...geo, address: addr, details: detailsInput, coordinates: coords});
      if(seq === requestSeq.current) setQuote(q);
    } catch {
      if(seq === requestSeq.current) setGeocodeError('No fue posible validar la entrega con el servidor. Intenta nuevamente.');
    } finally {
      if(seq === requestSeq.current) setIsEvaluating(false);
    }
  }, [detailsInput]);

  useEffect(()=>()=>{++requestSeq.current; ++reverseGeocodeReqSeqRef.current; if(debounceTimeoutRef.current) clearTimeout(debounceTimeoutRef.current)},[]);

  // Synchronize inputs when modal opens
  useEffect(() => {
    if (isOpen) {
      const initialAddr = currentAddress ?? '';
      const initialDetails = currentDetails ?? '';
      const initialCoords = currentCoordinates ?? {};
      ++requestSeq.current;
      ++reverseGeocodeReqSeqRef.current;
      if (debounceTimeoutRef.current) clearTimeout(debounceTimeoutRef.current);

      setPhotoId(currentPhotoId);setPhotoNotice('');setSaveAddress(false);
      setSavedName(savedAddressOptions?.name || '');setSavedDefault(savedAddressOptions?.isDefault || false);
      setAddressInput(initialAddr);
      setMunicipalityInput(currentTerritory?.municipality || '');
      setOtherMunicipality(!!currentTerritory?.municipality && !coverageMunicipality(currentTerritory.municipality));
      setAddressCandidates([]);setSearchMessage('');setLocatedAddress('');
      chosenAddressPoint.current = initialAddr.trim() && validDestinationCoordinates(initialCoords) ? initialCoords : null;
      setSuggestion(null);
      setDetailsInput(initialDetails);
      setPinCoordinates(initialCoords);
      setPointState(initialAddr.trim() && validDestinationCoordinates(initialCoords) ? 'verified' : 'reference');
      setQuote(null);
      setTerritory(currentTerritory ?? {});
      setIsGeocoding(false);
      setIsEvaluating(false);
      setGeocodeError(null); setReverseFailure(null);
      setIsReverseGeocoding(false);
      cancelDeviceLocation(true);

      if (initialAddr.trim() && validDestinationCoordinates(initialCoords)) evaluateAddressQuote(initialCoords, initialAddr, currentTerritory);
    }
    return () => {
      ++locationSeq.current;
      deviceLocationRef.current?.cancel();
      locationPending.current = false;
      ++requestSeq.current; ++reverseGeocodeReqSeqRef.current;
      if (debounceTimeoutRef.current) clearTimeout(debounceTimeoutRef.current);
    };
  }, [isOpen]);

  /**
   * Ejecuta la geocodificación inversa para las coordenadas del pin.
   * Soporta múltiples movimientos descartando resultados obsoletos (reqId).
   * Mantiene en sincronía el pin, la dirección y la cotización.
   */
  const triggerReverseGeocode = async (newCoords: LatLng, source: PointSource, retry = false) => {
    const chosen = chosenAddressPoint.current;
    const adjusting = chosen && (source === 'pin' || retry) && haversine(chosen, newCoords) <= PIN_ADJUSTMENT_METERS;
    if (!retry) {
      detachPhoto();
      if (!adjusting && (chosen || isAddressSynced || reviewingPoint)) {
        chosenAddressPoint.current = null;
        setAddressInput('');
      }
      setPinCoordinates(newCoords);
    }
    const reqId = ++reverseGeocodeReqSeqRef.current;
    ++requestSeq.current; setQuote(null); setTerritory({});
    setAddressCandidates([]);setSearchMessage('');setLocatedAddress('');
    setSuggestion(null);
    setReverseFailure(null);setIsReverseGeocoding(true);setIsGeocoding(false);setIsEvaluating(false);setPointState('selected');setGeocodeError(null);
    if(debounceTimeoutRef.current) clearTimeout(debounceTimeoutRef.current);
    try {
      const result = await api.reverseGeocode(newCoords.lat,newCoords.lng);
      if(reqId !== reverseGeocodeReqSeqRef.current) return;
      const city = result.municipality?.trim();
      const cityKey = (value:string) => coverageMunicipality(value)?.code || normalizeTerritoryString(value);
      const changedCity = city && municipalityInput.trim() && cityKey(city) !== cityKey(municipalityInput);
      if (city) {
        if (changedCity) {
          chosenAddressPoint.current = null;
          setAddressInput('');
          setSearchMessage(`El punto está en ${city}. Habías elegido ${municipalityInput}. Revisa la dirección antes de confirmar.`);
        }
        setMunicipalityInput(city);setOtherMunicipality(!coverageMunicipality(city));
      }
      const fromCadastre = result.source === 'BOGOTA_CADASTRE';
      if ((fromCadastre && result.approximate) || (adjusting && !changedCity && result.address !== addressInput)) {
        // Never silently replace a selected address with a nearby building's number.
        setSuggestion({address:result.address, fromCadastre});
        setAddressInput(draft => draft.trim() ? draft : result.address);
        setTerritory({municipality: city, locality: result.locality});
        setPointState('review');
        return;
      }
      if (!adjusting || changedCity) chosenAddressPoint.current = newCoords;
      setLocatedAddress(result.address);
      setAddressInput(result.address);setTerritory(result);setPointState('verified');
      void evaluateAddressQuote(newCoords,result.address,result);
    } catch (error) {
      if (reqId === reverseGeocodeReqSeqRef.current) {
        const failure = error instanceof ReverseGeocodeError ? error : new ReverseGeocodeError('unavailable');
        setReverseFailure({source,error:failure});
        setPointState(failure.kind === 'invalid' ? 'reference' : 'review');
      }
    } finally {
      if (reqId === reverseGeocodeReqSeqRef.current) setIsReverseGeocoding(false);
    }
  };

  const consumeDeviceLocation = async (attempt: DeviceLocationAttempt) => {
    activeLocationAttempt.current = attempt;
    locationPending.current = true;
    const seq = ++locationSeq.current;
    ++requestSeq.current; ++reverseGeocodeReqSeqRef.current;
    if (debounceTimeoutRef.current) clearTimeout(debounceTimeoutRef.current);
    // Keep a quote for the unchanged draft until a new location actually arrives.
    // Opening the form resets it separately; never restore a previous render's draft on denial.
    setIsEvaluating(false); setIsGeocoding(false); setIsReverseGeocoding(false);
    setGeocodeError(null); setLocationError(null); setLocationErrorKind(null); setLocationAccuracy(null); setLocationAge(null); setIsLocating(true);
    try {
      const location = await attempt.result;
      if (!location || seq !== locationSeq.current) return;
      setLocationAccuracy(location.accuracyMeters);
      setLocationAge(location.ageSeconds);
      void triggerReverseGeocode(location.coordinates, 'gps');
    } catch (error) {
      if (seq === locationSeq.current) {
        setLocationError(error instanceof Error ? error.message : 'No pudimos obtener tu ubicación. Escribe tu dirección o intenta de nuevo.');
        setLocationErrorKind(error instanceof DeviceLocationError ? error.kind : 'unavailable');
      }
    } finally {
      if (seq === locationSeq.current) { locationPending.current = false; setIsLocating(false); }
    }
  };

  const handleUseCurrentLocation = () => {
    if (locationPending.current) return;
    // No permissions.query(), await or effect before the native request.
    const attempt = beginDeviceLocation(deviceLocationRef.current!);
    void consumeDeviceLocation(attempt);
  };

  // Subscribe to a request already started by the saved-address button.
  // StrictMode may subscribe twice, but it must not issue another native request.
  useEffect(() => {
    if (!isOpen) { cancelDeviceLocation(); return; }
    if (initialLocationAttempt) void consumeDeviceLocation(initialLocationAttempt);
    return () => { ++locationSeq.current; };
  }, [isOpen, initialLocationAttempt]);

  const enterAddressManually = () => {
    cancelDeviceLocation();
    addressInputRef.current?.focus();
    if (isAddressSynced && validDestinationCoordinates(pinCoordinates)) void evaluateAddressQuote(pinCoordinates, addressInput, territory);
  };

  // Never infer the city from street numbers or automatically select the provider's first hit.
  const searchAddress = (val: string, municipality: string) => {
    cancelDeviceLocation();detachPhoto();setReverseFailure(null);
    chosenAddressPoint.current = null;
    setSuggestion(null);
    setAddressInput(val);setMunicipalityInput(municipality);
    setPointState('reference');setQuote(null);setTerritory({});setGeocodeError(null);
    setAddressCandidates([]);setLocatedAddress('');setSearchMessage('');setIsEvaluating(false);
    ++requestSeq.current;
    const seq=++reverseGeocodeReqSeqRef.current;
    setIsReverseGeocoding(false);setIsGeocoding(false);
    if(debounceTimeoutRef.current) clearTimeout(debounceTimeoutRef.current);
    if(!municipality.trim()) {if(val.trim())setSearchMessage('Elige el municipio de entrega para ubicar tu dirección.');return;}
    if(!val.trim()) return;
    setIsGeocoding(true);
    debounceTimeoutRef.current=setTimeout(async()=>{
      const result=await api.forwardGeocode(val,municipality);
      if(seq!==reverseGeocodeReqSeqRef.current) return;
      setIsGeocoding(false);setAddressCandidates(result.candidates);setSearchMessage(result.message);
    },500);
  };
  const handleAddressInputChange = (val: string) => {
    if (!reviewingPoint) return searchAddress(val,municipalityInput);
    // This edits the annotation on a fresh pin. Searching for a different point is explicit.
    cancelDeviceLocation();
    chosenAddressPoint.current = val.trim() ? destinationPoint : null;
    setAddressInput(val);
  };
  const handleMunicipalityChange = (name: string) => {
    // After a failed lookup, filling the missing municipality is part of annotating the pin.
    // Changing an existing municipality still requires selecting the destination again.
    if (reviewingPoint && reverseFailure && !municipalityInput.trim() && name) {
      cancelDeviceLocation();
      setMunicipalityInput(name);
      setTerritory({municipality: name});
      return;
    }
    searchAddress(chosenAddressPoint.current || reviewingPoint ? '' : addressInput, name);
  };
  const selectAddressCandidate = (candidate:AddressSearchCandidate) => {
    cancelDeviceLocation();detachPhoto();setReverseFailure(null);++reverseGeocodeReqSeqRef.current;
    chosenAddressPoint.current = candidate.coordinates;
    if(debounceTimeoutRef.current) clearTimeout(debounceTimeoutRef.current);
    setAddressCandidates([]);setSearchMessage('');setLocatedAddress(candidate.source === 'BOGOTA_CADASTRE'
      ? candidate.formattedAddress + ' · Catastro de Bogotá' : candidate.formattedAddress);
    setPinCoordinates(candidate.coordinates);setTerritory(candidate);setPointState('verified');setGeocodeError(null);
    setIsGeocoding(false);setIsReverseGeocoding(false);
    // Keep the customer's street text; display the verified provider address alongside it.
    evaluateAddressQuote(candidate.coordinates,addressInput,candidate);
  };
  const confirmDestinationPoint = () => {
    if (!canValidatePoint || !destinationPoint) return;
    setReverseFailure(null);cancelDeviceLocation();
    ++reverseGeocodeReqSeqRef.current;
    if(debounceTimeoutRef.current) clearTimeout(debounceTimeoutRef.current);
    if (reviewingPoint && suggestion?.fromCadastre && suggestion.address === addressInput) setLocatedAddress(addressInput + ' · Catastro de Bogotá');
    chosenAddressPoint.current = destinationPoint;
    setSuggestion(null);
    setIsGeocoding(false); setIsReverseGeocoding(false); setPointState('verified'); setGeocodeError(null);
    evaluateAddressQuote(destinationPoint,addressInput,territory);
  };

  const handleCoordinateChange = (axis: 'lat' | 'lng', value: string) => {
    detachPhoto();setReverseFailure(null);
    setSuggestion(null);
    cancelDeviceLocation();
    ++requestSeq.current; ++reverseGeocodeReqSeqRef.current;
    if (debounceTimeoutRef.current) clearTimeout(debounceTimeoutRef.current);
    setTerritory({}); setLocatedAddress(''); setAddressCandidates([]); setGeocodeError(null); setSearchMessage('');
    setQuote(null); setPointState('selected'); setIsGeocoding(false); setIsReverseGeocoding(false); setIsEvaluating(false);
    setPinCoordinates(previous => ({...previous,[axis]:value.trim() ? Number(value) : undefined}));
  };

  // Requisito 4: Al confirmar, onConfirmAddress debe recibir los datos de esa misma ubicación
  const canConfirm = 
    (!(savedAddressOptions || saveAddress) || !!savedName.trim()) && !!addressInput.trim() && !!destinationPoint &&
    !isLocating && !isEvaluating && !isGeocoding && 
    !isReverseGeocoding && 
    isAddressSynced && 
    !geocodeError &&
    !!quote && 
    quote.eligibilityStatus !== 'ADDRESS_NEEDS_CONFIRMATION';

  const handleConfirm = () => {
    if (canConfirm && quote && destinationPoint) {
      // Requisito 5: Conserva lo escrito en «Torre / Apto / Portería» (detailsInput)
      if(onConfirmAddress(addressInput,detailsInput,destinationPoint,quote,{name:savedName,isDefault:savedDefault,referencePhotoId:photoId,saveAddress})!==false) (onConfirmed || onClose)();
    }
  };

  const isTurbo = !!quote?.availableModes?.turbo;
  const isTurboDividido = !!quote?.availableModes?.turboDividido;
  const isScheduledOnly = !isTurbo && !isTurboDividido && !!quote?.availableModes?.scheduled;
  const isOutOfAllCoverage = quote?.eligibilityStatus === 'OUT_OF_COVERAGE';

  const detectedLocality = useMemo(() => {
    return quote?.locality || ''; 
  }, [quote?.detectedLocality, pinCoordinates, addressInput]);
  const localityName = quote?.locality || quote?.municipality || 'Pendiente de identificar';
  const isTurboLocality = (TURBO_ALLOWED_LOCALITIES as readonly string[]).includes(detectedLocality.toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
  const isAutoSwitchedToScheduled = !!quote?.availableModes?.scheduled && (
    !!quote?.autoSwitchedToScheduled ||
    isScheduledOnly ||
    (!isTurboLocality && !!quote?.availableModes?.scheduled));

  if (!isOpen) return null;
  const mapProps = {
    point: destinationPoint, stores,
    label: isPreviousPoint ? 'Punto anterior' : isReverseGeocoding ? 'Consultando…' : 'Ajusta el pin aquí',
    onSelect: (coords: LatLng) => {cancelDeviceLocation(); void triggerReverseGeocode(coords, 'pin');},
  };
  const streetMap = <OpenStreetAddressMap {...mapProps}/>;

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 md:p-4 animate-in fade-in">
      <div className="bg-white rounded-3xl w-full max-w-2xl min-[669px]:max-w-4xl max-h-[94vh] flex flex-col shadow-2xl overflow-hidden border border-slate-100">
        
        {/* Header */}
        <div className="p-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/90">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-2xl bg-red-600 text-white flex items-center justify-center shadow-md">
              <MapPin className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-black text-slate-900 text-sm md:text-base leading-tight">
                ¿Dónde entregamos tu pedido?
              </h3>
              <p className="text-[11px] text-slate-500 font-medium">
                Zonas habilitadas de Bogotá, Soacha, Chía y Cajicá
              </p>
            </div>
          </div>
          <button
            onClick={onClose} aria-label="Cerrar formulario de dirección"
            className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-500 transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          <CurrentLocationAction onClick={handleUseCurrentLocation} busy={isLocating} readingAddress={isReverseGeocoding} error={locationError} errorKind={locationErrorKind} onManualAddress={enterAddressManually} accuracyMeters={locationAccuracy} ageSeconds={locationAge}/>
          
          {reverseFailure && destinationPoint && !isLocating && <div role="alert" className="rounded-xl bg-amber-50 p-3 text-xs leading-relaxed text-amber-900">
            <p>{reverseFailure.source === 'gps' ? 'Encontramos tu ubicación y conservamos el pin.' : 'Conservamos el punto que marcaste.'} {reverseFailure.error.message}</p>
            <button type="button" onClick={() => void triggerReverseGeocode(destinationPoint, reverseFailure.source, true)} className="min-h-11 px-2 font-semibold underline">Reintentar dirección</button>
            <button type="button" onClick={enterAddressManually} className="min-h-11 px-2 font-semibold underline">Escribir dirección</button>
          </div>}

          {!savedAddressOptions && <label className="flex items-center gap-2 text-xs text-slate-700"><input type="checkbox" checked={saveAddress} onChange={e=>setSaveAddress(e.target.checked)}/>{accountCustomer?'Guardar esta dirección en mi cuenta':'Guardar esta dirección en este dispositivo'}</label>}
          {(savedAddressOptions || saveAddress) && <div className="p-3 rounded-2xl bg-slate-50 space-y-2">
            <label className="block text-xs font-bold text-slate-700">Nombre de la dirección<input aria-label="Nombre de la dirección guardada" value={savedName} maxLength={60} onChange={e=>setSavedName(e.target.value)} className="block w-full mt-1 p-3 rounded-xl border border-slate-200 bg-white text-sm"/></label>
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={savedDefault} onChange={e=>setSavedDefault(e.target.checked)}/>Usar como predeterminada</label>
            {saveError && <p role="status" className="text-xs text-amber-800">{saveError}</p>}
          </div>}
          <div className="space-y-1">
            <label htmlFor="delivery-municipality" className="block text-xs font-bold text-slate-700">Municipio de entrega</label>
            <select id="delivery-municipality" aria-label="Municipio de entrega" value={otherMunicipality?'OTHER':(coverageMunicipality(municipalityInput)?.name || '')}
              onChange={e=>{const other=e.target.value==='OTHER';setOtherMunicipality(other);handleMunicipalityChange(other?'':e.target.value)}}
              className="min-h-11 w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:border-red-500">
              <option value="">Selecciona el municipio</option>
              {COVERAGE_MUNICIPALITIES.filter(m=>m.active).map(m=><option key={m.code} value={m.name}>{m.name}</option>)}
              <option value="OTHER">Otro municipio</option>
            </select>
            {otherMunicipality && <input aria-label="Nombre del municipio" value={municipalityInput} onChange={e=>searchAddress(addressInput,e.target.value)} placeholder="Escribe el municipio" className="min-h-11 w-full px-3 py-2 border border-slate-200 rounded-xl text-sm"/>}
          </div>
          {/* Address Inputs */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2 space-y-1">
              <label className="text-[11px] font-bold text-slate-700 flex items-center justify-between">
                <span className="flex items-center gap-1.5">
                  <span>Dirección de entrega</span>
                  <span className={`text-[10px] px-2 py-0.2 rounded-full font-bold border ${
                    isTurboLocality
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : 'bg-blue-50 text-blue-800 border-blue-200'
                  }`}>
                    {quote?.locality ? 'Localidad' : 'Municipio'}: {localityName} {isTurbo ? '⚡' : isScheduledOnly ? '📅' : ''}
                  </span>
                </span>
                {isReverseGeocoding ? (
                  <span className="text-red-600 text-[10px] animate-pulse flex items-center gap-1 font-bold">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    Buscando la dirección de este punto…
                  </span>
                ) : isGeocoding ? (
                  <span className="text-red-600 text-[10px] animate-pulse flex items-center gap-1 font-bold">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    Ubicando en mapa...
                  </span>
                ) : null}
              </label>
              <div className="relative">
                <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                <input
                  type="text"
                  ref={addressInputRef}
                  value={addressInput}
                  onChange={e => handleAddressInputChange(e.target.value)}
                  aria-label="Dirección de entrega"
                  placeholder="Escribe tu dirección de entrega"
                  className={`w-full pl-9 pr-9 py-2.5 text-xs bg-slate-50 border rounded-xl focus:bg-white focus:outline-none focus:border-red-500 font-medium transition shadow-2xs ${
                    isReverseGeocoding ? 'border-red-400 bg-red-50/20' : 'border-slate-200'
                  }`}
                />
                {isReverseGeocoding && (
                  <div className="absolute right-3 top-2.5">
                    <Loader2 className="w-4 h-4 text-red-600 animate-spin" />
                  </div>
                )}
              </div>
            </div>

            {/* Requisito 5: Conserva lo escrito en «Torre / Apto / Portería» */}
            <div className="space-y-1">
              <label htmlFor="delivery-details" className="text-[11px] font-bold text-slate-700">Torre / Apto / Portería (Opcional)</label>
              <input
                type="text"
                id="delivery-details"
                value={detailsInput}
                onChange={e => setDetailsInput(e.target.value)}
                className="w-full px-3 py-2.5 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:border-red-500 font-medium transition shadow-2xs"
              />
            </div>
          </div>

          {searchMessage && <p role="status" className="text-xs text-slate-600">{searchMessage}</p>}
          {reviewingPoint && <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 pt-3 text-xs leading-relaxed text-amber-950">
            <p role="status">{suggestion ? <>
              {suggestion.fromCadastre
                ? <>Placa cercana según <a href="https://datosabiertos.bogota.gov.co/dataset/placa-domiciliaria" target="_blank" rel="noreferrer" className="underline">Catastro de Bogotá</a></>
                : 'Dirección cercana en el mapa'}
              {' · '}<strong>{suggestion.address}</strong>. {differentStreet
                ? <>La sugerencia no coincide con tu dirección. Valida <strong>{addressInput}</strong> si es correcta o cámbiala.</>
                : 'Revisa la dirección o corrígela antes de validar.'}
            </> : 'Escribe la dirección exacta de entrega.'} Conservaremos el punto que marcaste.</p>
            {suggestion && addressInput !== suggestion.address && <button type="button" className="mr-4 min-h-11 font-bold underline"
              onClick={() => handleAddressInputChange(suggestion.address)}>Usar placa sugerida</button>}
            {suggestion && <button type="button" className="mr-4 min-h-11 font-bold underline" onClick={enterAddressManually}>Editar dirección</button>}
            <button type="button" className="min-h-11 font-bold underline" onClick={() => {
              searchAddress('', municipalityInput);
              addressInputRef.current?.focus();
            }}>Buscar otra dirección</button>
          </div>}
          {addressCandidates.length>0 && <div aria-label="Direcciones encontradas" className="space-y-2">
            {addressCandidates.map(candidate=><button type="button" key={candidate.placeId} onClick={()=>selectAddressCandidate(candidate)} className="min-h-11 w-full text-left rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm hover:border-red-500 focus-visible:ring-2 focus-visible:ring-red-500">
              <span className="block font-semibold">{candidate.formattedAddress}</span><span className="block text-xs text-slate-500">{candidate.municipality}{candidate.locality?` · ${candidate.locality}`:''} · Elegir esta dirección</span>
            </button>)}
            {addressCandidates.some(candidate => candidate.source === 'BOGOTA_CADASTRE') &&
              <a href="https://datosabiertos.bogota.gov.co/dataset/placa-domiciliaria" target="_blank" rel="noreferrer" className="inline-block py-2 text-xs underline">Fuente de la placa · Catastro de Bogotá</a>}
          </div>}
          {isPreviousPoint && <p role="status" className="rounded-xl bg-amber-50 p-3 text-xs text-amber-900">Punto anterior · pendiente de validar. Elige una dirección o vuelve a marcar el destino en el mapa.</p>}
          {locatedAddress && <p role="status" className="rounded-xl bg-blue-50 p-3 text-xs text-blue-950">Punto ubicado: {locatedAddress}. Revisa el mapa antes de confirmar.</p>}
          <details className="p-3 rounded-xl border border-slate-200 space-y-2">
            <summary className="text-xs font-bold cursor-pointer">Completar o confirmar el punto de entrega</summary>
            <label className="block text-xs font-bold">Localidad (si falta identificarla)
              <select aria-label="Localidad de entrega" value={territory.locality || ''} onChange={e=>{
                cancelDeviceLocation();
                const next={...territory, municipality:'Bogotá D.C.',locality:e.target.value};
                setTerritory(next);
                if (isAddressSynced) void evaluateAddressQuote(pinCoordinates,addressInput,next);
              }} className="block w-full p-2 border rounded-lg">
                <option value="">Identificar por el punto de entrega</option>
                {TERRITORY_OPTIONS.flatMap(g=>g.items).filter(i=>i.locality).map(i=><option key={i.locality} value={i.locality}>{i.label}</option>)}
              </select>
            </label>
            <p className="text-xs">También puedes confirmar el punto exacto del destino. El servidor valida su localidad y cobertura urbana.</p>
            <div className="flex gap-2">
              {(['lat','lng'] as const).map(axis=><label key={axis} className="text-xs min-w-0">{axis==='lat'?'Latitud del destino':'Longitud del destino'}<input aria-label={axis==='lat'?'Latitud del destino':'Longitud del destino'} type="number" step="any" value={pinCoordinates[axis] ?? ''} onChange={e=>handleCoordinateChange(axis,e.target.value)} className="w-full border rounded p-2" /></label>)}
            </div>
            {!reviewingPoint && <button onClick={confirmDestinationPoint} disabled={!canValidatePoint} className="text-xs font-bold text-red-700 underline disabled:text-slate-400">Validar este destino</button>}
          </details>

          {/* Banner obligatorio de transición a Envío Programado */}
          {isAutoSwitchedToScheduled && (
            <div className="p-3 bg-blue-50 border border-blue-200 rounded-2xl text-xs text-blue-950 flex items-start gap-2.5 animate-in fade-in">
              <Calendar className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
              <div className="flex-1">
                <p className="font-extrabold text-blue-900 text-xs">
                  Para esta dirección, continuamos con envío programado. Elige cuándo recibir tu pedido
                </p>
                <p className="text-[11px] text-blue-800 mt-0.5">
                  {!isTurboLocality
                    ? `Tu dirección se encuentra en ${localityName}. Las entregas Turbo y Turbo Dividido aplican únicamente en Kennedy, Suba y Engativá.`
                    : quote?.message || 'Hay horarios de entrega disponibles para esta dirección.'}
                </p>
              </div>
            </div>
          )}

          {/* Requisito 6: Si falla la consulta, informa al usuario */}
          {geocodeError && (
            <div className="p-3 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start gap-2.5 animate-in fade-in">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div className="flex-1">
                <p className="font-bold text-[11px]">{geocodeError}</p>
                <p className="text-[10px] text-amber-700 mt-0.5">
                  La confirmación se encuentra pausada para evitar enviar tu pedido a una dirección previa no coincidente.
                </p>
              </div>
            </div>
          )}

          {/* Map with Draggable Pin */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-slate-600">
              <div className="flex items-center gap-1.5 font-bold text-red-600 bg-red-50 px-2.5 py-1 rounded-lg border border-red-100">
                <Compass className="w-3.5 h-3.5 animate-spin" />
                <span>Mueve el pin o haz clic en el mapa para ubicar tu dirección</span>
              </div>
              <span className="font-mono text-[10px] text-slate-400 hidden sm:inline">
                {destinationPoint ? `${destinationPoint.lat.toFixed(4)}, ${destinationPoint.lng.toFixed(4)}` : 'Punto de entrega pendiente'}
              </span>
            </div>

            <div className="h-56 min-[669px]:h-72 w-full rounded-2xl overflow-hidden border border-slate-200 shadow-inner relative">
              {maps === undefined ? <p role="status" className="p-4 text-sm text-slate-600">Cargando el mapa…</p>
                : maps && !webMapIssue ? <APIProvider apiKey={maps.apiKey}>
                  <DeliveryMapAvailability fallback={streetMap}>
                    <AddressStreetMap {...mapProps} mapId={maps.addressMapId}/>
                  </DeliveryMapAvailability>
                </APIProvider> : streetMap}

              {/* Requisito 6: Indicadores durante la consulta */}
              {isReverseGeocoding && (
                <div className="absolute top-2 left-2 bg-slate-900/90 text-white backdrop-blur-xs px-2.5 py-1.5 rounded-xl text-[10px] font-bold flex items-center gap-1.5 shadow-lg z-10 animate-in fade-in border border-white/20">
                  <Loader2 className="w-3.5 h-3.5 text-yellow-400 animate-spin" />
                  <span>Obteniendo dirección del destino...</span>
                </div>
              )}

              {isEvaluating && !isReverseGeocoding && (
                <div className="absolute top-2 right-2 bg-white/90 backdrop-blur-xs px-2.5 py-1 rounded-lg border border-slate-200 text-[10px] font-bold text-slate-700 flex items-center gap-1.5 shadow-sm">
                  <div className="w-3 h-3 border-2 border-red-600 border-t-transparent rounded-full animate-spin"></div>
                  <span>Calculando cobertura...</span>
                </div>
              )}
            </div>
          </div>

          <EntrancePhotoPicker key={`${pinCoordinates.lat}|${pinCoordinates.lng}|${addressInput}`} photoId={photoId} onChange={setPhotoId} disabled={!isAddressSynced || !destinationPoint}/>
          {photoNotice && <p role="status" className="text-xs text-slate-600">{photoNotice}</p>}

          {/* Dynamic Delivery Quote & Mode Evaluation Card */}
          {quote && (
            <div
              className={`p-3.5 rounded-2xl border transition-all ${
                isTurbo
                  ? 'bg-emerald-50/80 border-emerald-200 text-emerald-950'
                  : isTurboDividido
                  ? 'bg-amber-50/90 border-amber-200 text-amber-950'
                  : isScheduledOnly
                  ? 'bg-blue-50/90 border-blue-200 text-blue-950'
                  : 'bg-rose-50/80 border-rose-200 text-rose-950'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2.5">
                  {isTurbo ? (
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                  ) : isTurboDividido ? (
                    <Sparkles className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                  ) : isScheduledOnly ? (
                    <Calendar className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                  )}

                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      {isTurbo && (
                        <>
                          <span className="text-xs font-black uppercase px-2 py-0.5 rounded-md bg-emerald-600 text-white">
                            Cobertura Turbo Confirmada
                          </span>
                        </>
                      )}

                      {isTurboDividido && (
                        <>
                          <span className="text-xs font-black uppercase px-2 py-0.5 rounded-md bg-amber-600 text-white">
                            Turbo Dividido Disponible
                          </span>
                          <span className="text-xs font-black bg-yellow-400 text-red-950 px-2 py-0.5 rounded-md flex items-center gap-1">
                            {quote.turboDividido?.shipmentCount} entregas
                          </span>
                        </>
                      )}

                      {isScheduledOnly && (
                        <>
                          <span className="text-xs font-black uppercase px-2 py-0.5 rounded-md bg-blue-600 text-white">
                            Envío Programado Disponible
                          </span>
                          <span className="text-[11px] font-bold bg-white/80 text-blue-900 px-2 py-0.5 rounded-md border border-blue-200">
                            Franjas horarias disponibles
                          </span>
                        </>
                      )}

                      {isOutOfAllCoverage && (
                        <span className="text-xs font-black uppercase px-2 py-0.5 rounded-md bg-rose-600 text-white">
                          Sin Cobertura en la Zona
                        </span>
                      )}
                    </div>

                    {!isTurbo && <p className="text-xs font-semibold mt-1.5 leading-snug">{quote.message}</p>}

                    {quote.assignedStoreName && (
                      <p className="text-[11px] mt-1 opacity-90">
                        Sede asignada automáticamente: <strong>{quote.assignedStoreName}</strong>
                      </p>
                    )}
                  </div>
                </div>

                {isTurbo && (
                  <button
                    onClick={() => setShowBreakdown(!showBreakdown)}
                    className="text-[10px] font-bold text-emerald-800 underline hover:text-emerald-950 shrink-0"
                  >
                    {showBreakdown ? 'Ocultar desglose' : 'Ver cálculo de cobertura'}
                  </button>
                )}
              </div>

              {/* Delivery options badges */}
              <div className="mt-2.5 pt-2 border-t border-slate-200/60 flex flex-wrap gap-2 text-[11px]">
                {quote.availableModes.turbo && (
                  <span className="bg-emerald-100 text-emerald-800 font-bold px-2 py-0.5 rounded-md">
                    ✓ Turbo habilitado
                  </span>
                )}
                {quote.availableModes.turboDividido && (
                  <span className="bg-amber-100 text-amber-900 font-bold px-2 py-0.5 rounded-md">
                    ✓ Turbo Dividido ({quote.turboDividido?.shipmentCount} motos)
                  </span>
                )}
                {quote.availableModes.scheduled && (
                  <span className="bg-blue-100 text-blue-900 font-bold px-2 py-0.5 rounded-md">
                    ✓ Envío Programado disponible
                  </span>
                )}
                {!isOutOfAllCoverage && quote.assignedStoreId && <span className="text-slate-600">
                  Distancia: <strong>{quote.geographicDistanceKm} km</strong> • Ruta vial estimada: <strong>{quote.roadDistanceKm} km</strong>
                </span>}
              </div>

              {/* Detailed ETA Components Breakdown */}
              {showBreakdown && quote.etaComponents && (
                <div className="mt-2.5 p-2.5 bg-white/90 rounded-xl text-[10px] space-y-1 border border-emerald-200 text-slate-700">
                  <div className="flex justify-between">
                    <span>Alistamiento en bodega (3 min base + picking):</span>
                    <strong>{quote.etaComponents.preparationReadySeconds}s</strong>
                  </div>
                  <div className="flex justify-between">
                    <span>Disponibilidad repartidor en sede:</span>
                    <strong>{quote.etaComponents.courierReadyAtWarehouseSeconds}s</strong>
                  </div>
                  <div className="flex justify-between">
                    <span>Verificación de precintos y entrega:</span>
                    <strong>{quote.etaComponents.pickupHandoffSeconds}s</strong>
                  </div>
                  <div className="flex justify-between">
                    <span>Desplazamiento vial en moto Bogotá (23 km/h):</span>
                    <strong>{quote.etaComponents.roadTravelSeconds}s</strong>
                  </div>
                  <div className="flex justify-between">
                    <span>Entrega física en portería / puerta:</span>
                    <strong>{quote.etaComponents.customerHandoffSeconds}s</strong>
                  </div>
                  <div className="flex justify-between">
                    <span>Margen operativo Bogotá:</span>
                    <strong>{quote.etaComponents.operationalBufferSeconds}s</strong>
                  </div>
                  <div className="flex justify-between pt-1 border-t border-slate-200 font-extrabold text-slate-900">
                    <span>Estimación para evaluar la cobertura:</span>
                    <span>{quote.etaComponents.totalSeconds} segundos ({quote.estimatedMinutes} minutos ≤ 1.500s)</span>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="p-4 border-t border-slate-100 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-slate-600">
            {isLocating ? <span className="text-slate-600">Esperando la ubicación del dispositivo…</span> : isReverseGeocoding ? (
              <span className="text-red-600 font-bold flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Consultando la dirección del punto…
              </span>
            ) : reviewingPoint ? (
              <button type="button" className="line-clamp-2 break-words text-left font-bold text-amber-900 underline" onClick={enterAddressManually}>
                {needsStreetNumber ? 'Escribe la vía y el número de este punto' : (addressInput === suggestion?.address ? 'Revisa la placa aproximada' : 'Revisa la dirección del pin') + ' · ' + addressInput}
              </button>
            ) : !isAddressSynced && (reverseFailure || geocodeError) ? (
              <span className="text-amber-700 font-bold">Punto pendiente de validar</span>
            ) : isTurbo ? (
              <span className="text-emerald-700 font-bold">✓ Cumple los criterios de cobertura Turbo</span>
            ) : isTurboDividido ? (
              <span className="text-amber-800 font-bold">✓ Distribución por capacidad verificada para esta compra</span>
            ) : isScheduledOnly ? (
              <span className="text-blue-800 font-bold">✓ Disponible para Envío Programado</span>
            ) : (
              <span className="text-rose-700 font-bold">{quote?.eligibilityStatus === 'OUT_OF_COVERAGE' ? 'Ubicación fuera de cobertura' : quote?.message || 'Completa y valida tu dirección'}</span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-200 rounded-xl transition"
            >
              Cancelar
            </button>
            <button
              onClick={reviewingPoint ? confirmDestinationPoint : handleConfirm}
              disabled={reviewingPoint ? !canValidatePoint : !canConfirm}
              className="bg-red-600 hover:bg-red-700 disabled:bg-slate-300 text-white font-black text-sm min-h-11 px-5 py-2.5 rounded-xl shadow-md transition disabled:cursor-not-allowed flex items-center gap-1.5"
            >
              {isLocating ? <span>Obteniendo ubicación…</span> : isReverseGeocoding ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Obteniendo dirección...</span>
                </>
              ) : isEvaluating ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Cotizando cobertura...</span>
                </>
              ) : reviewingPoint ? (
                <span>Validar este destino</span>
              ) : !isAddressSynced ? (
                <span>Esperando dirección...</span>
              ) : (
                <>
                  <span>{savedAddressOptions ? 'Guardar cambios' : 'Usar esta dirección'}</span>
                  <ChevronRight className="w-4 h-4" />
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
