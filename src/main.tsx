import { DriverPanel } from './components/dispatch/DriverPanel';
import { DispatchSimulation } from './components/dispatch/DispatchSimulation';
import { SessionPolicyGate } from './components/common/SessionPolicyGate';
import { BoltLoading } from './components/common/BoltLoading';
import { createRoot } from 'react-dom/client';
import { lazy, Suspense } from 'react';
import { DemoCashReview } from './components/customer/DemoCashReview';
import { CHECKOUT_PREVIEW_PATH, CheckoutPreview } from './components/customer/CheckoutPreview';
import { StorefrontPage, storefrontLegalPage } from './customer/StorefrontPage';
import './index.css';

const DemoCargoTracking = lazy(() => import('./components/customer/DemoCargoTracking').then(module => ({ default: module.DemoCargoTracking })));
const path=window.location.pathname;
const isCustomerSurface = document.documentElement.dataset.boltSurface === 'cliente';
const cashReviewPath = path.replace(/\/$/, '');
const cargoPreview = path === '/demo/seguimiento-cargo';
const checkoutPreview = path === CHECKOUT_PREVIEW_PATH;
const page = cargoPreview
  ? <Suspense fallback={<p role="status">Cargando seguimiento…</p>}><DemoCargoTracking /></Suspense>
  : cashReviewPath === '/demo/efectivo' || cashReviewPath === '/demo/efectivo-suba'
  ? <DemoCashReview startInSuba={cashReviewPath === '/demo/efectivo-suba'} />
  : checkoutPreview
  ? <CheckoutPreview />
  : path === '/conductor' ? <DriverPanel />
  : path === '/simulacion' ? <DispatchSimulation />
  : <StorefrontPage path={path} />;
createRoot(document.getElementById('root')!).render(
  cargoPreview || checkoutPreview || storefrontLegalPage(path)
    ? page
    : <SessionPolicyGate pending={isCustomerSurface ? <BoltLoading /> : undefined}>{page}</SessionPolicyGate>,
);
