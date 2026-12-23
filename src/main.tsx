import { DriverPanel } from './components/dispatch/DriverPanel';
import { DispatchSimulation } from './components/dispatch/DispatchSimulation';
import { SessionPolicyGate } from './components/common/SessionPolicyGate';
import { BoltLoading } from './components/common/BoltLoading';
import { createRoot } from 'react-dom/client';
import { lazy, Suspense } from 'react';
import App from './App.tsx';
import { GoogleMapsConfigProvider } from './components/customer/GoogleMapsConfig';
import { DemoCashReview } from './components/customer/DemoCashReview';
import { CHECKOUT_PREVIEW_PATH, CheckoutPreview } from './components/customer/CheckoutPreview';
import {CustomerProvider} from './customer/client';
import {AccountPage,LegalPage} from './customer/AccountPages';
import type {LegalKind} from './customer/legal';
import './index.css';

// Google Maps Platform Quota Defense & Global Listener
(window as any).gm_authFailure = () => {
  window.dispatchEvent(new CustomEvent('gmp-quota-exceeded', {detail:{reason:'authorization'}}));
};
const origError = console.error;
console.error = (...args: unknown[]) => {
  origError.apply(console, args);
  const msg = args.map((a) => String(a)).join(' ');
  if (msg.includes('OverQuotaMapError') || msg.includes('QuotaExceededError')) {
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded', {detail:{reason:'quota'}}));
  }
};

const DemoCargoTracking = lazy(() => import('./components/customer/DemoCargoTracking').then(module => ({ default: module.DemoCargoTracking })));
const path=window.location.pathname;
const isCustomerSurface = document.documentElement.dataset.boltSurface === 'cliente';
const legalKind=path==='/eliminar-cuenta'?'eliminacion':path.startsWith('/legal/')?path.split('/')[2]:null;
const validLegal=['terminos','privacidad','eliminacion'].includes(legalKind||'');
const cashReviewPath = path.replace(/\/$/, '');
const cargoPreview = path === '/demo/seguimiento-cargo';
const page = cargoPreview
  ? <Suspense fallback={<p role="status">Cargando seguimiento…</p>}><DemoCargoTracking /></Suspense>
  : cashReviewPath === '/demo/efectivo' || cashReviewPath === '/demo/efectivo-suba'
  ? <DemoCashReview startInSuba={cashReviewPath === '/demo/efectivo-suba'} />
  : path === CHECKOUT_PREVIEW_PATH
  ? <CheckoutPreview />
  : path === '/conductor' ? <DriverPanel />
  : path === '/simulacion' ? <DispatchSimulation />
  : <CustomerProvider>{validLegal ? <LegalPage kind={legalKind as LegalKind}/> : path === '/cuenta' ? <AccountPage/>
      : <GoogleMapsConfigProvider><App/></GoogleMapsConfigProvider>}</CustomerProvider>;
createRoot(document.getElementById('root')!).render(
  cargoPreview || path === CHECKOUT_PREVIEW_PATH || validLegal
    ? page
    : <SessionPolicyGate pending={isCustomerSurface ? <BoltLoading /> : undefined}>{page}</SessionPolicyGate>,
);
