import { DriverPanel } from './components/dispatch/DriverPanel';
import { DispatchSimulation } from './components/dispatch/DispatchSimulation';
import { SessionPolicyGate } from './components/common/SessionPolicyGate';
import { BoltLoading } from './components/common/BoltLoading';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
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

const path=window.location.pathname;
const isCustomerSurface = document.documentElement.dataset.boltSurface === 'cliente';
const legalKind=path==='/eliminar-cuenta'?'eliminacion':path.startsWith('/legal/')?path.split('/')[2]:null;
const validLegal=['terminos','privacidad','eliminacion'].includes(legalKind||'');
const page = path === CHECKOUT_PREVIEW_PATH
  ? <CheckoutPreview />
  : path === '/conductor' ? <DriverPanel />
  : path === '/simulacion' ? <DispatchSimulation />
  : <CustomerProvider>{validLegal?<LegalPage kind={legalKind as LegalKind}/>:path==='/cuenta'?<AccountPage/>:<App/>}</CustomerProvider>;
createRoot(document.getElementById('root')!).render(
  path === CHECKOUT_PREVIEW_PATH || validLegal
    ? page
    : <SessionPolicyGate pending={isCustomerSurface ? <BoltLoading message="Comprobando el acceso a BOLT…" /> : undefined}>{page}</SessionPolicyGate>,
);
