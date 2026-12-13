import App from '../App';
import { AccountPage, LegalPage } from './AccountPages';
import { CustomerProvider } from './client';

// Google Maps calls this global when authorization fails.
Object.assign(window, {
  gm_authFailure: () => window.dispatchEvent(new CustomEvent('gmp-quota-exceeded', { detail: { reason: 'authorization' } })),
});
const originalError = console.error;
console.error = (...args: unknown[]) => {
  originalError.apply(console, args);
  const message = args.map(String).join(' ');
  if (message.includes('OverQuotaMapError') || message.includes('QuotaExceededError')) {
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded', { detail: { reason: 'quota' } }));
  }
};

export function storefrontLegalPage(path: string) {
  const kind = path === '/eliminar-cuenta' ? 'eliminacion' : path.startsWith('/legal/') ? path.split('/')[2] : null;
  return kind === 'terminos' || kind === 'privacidad' || kind === 'eliminacion' ? kind : null;
}

export function StorefrontPage({ path }: { path: string }) {
  const legalPage = storefrontLegalPage(path);
  return <CustomerProvider>
    {legalPage ? <LegalPage kind={legalPage} /> : path === '/cuenta' ? <AccountPage /> : <App />}
  </CustomerProvider>;
}
