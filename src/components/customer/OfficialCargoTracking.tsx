import { ExternalLink } from 'lucide-react';
import { cargoTrackingLink } from '../../lib/cargoTrackingLink';

// Keep the provider's address confirmation and contact tools on its own site.
// The BOLT map remains usable even if the provider blocks third-party storage.
export function OfficialCargoTracking({ url }: { url?: string }) {
  const link = cargoTrackingLink(url);
  if (!link) return null;
  return <a href={link} rel="noopener noreferrer" target="_blank" referrerPolicy="no-referrer"
    aria-label="Abrir seguimiento oficial de Rappi en otra pestaña"
    className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-slate-800 hover:bg-slate-50">
    Ver en Rappi <ExternalLink className="size-4" aria-hidden="true" />
  </a>;
}
