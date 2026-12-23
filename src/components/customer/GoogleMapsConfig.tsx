import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { backendFetch } from '../../lib/backendRequest';

type BrowserMaps = { apiKey: string; addressMapId?: string; trackingMapId?: string };
const clean = (value: unknown) => typeof value === 'string' ? value.trim() || undefined : undefined;

function browserMaps(value: Partial<BrowserMaps> | undefined): BrowserMaps | null {
  const apiKey = clean(value?.apiKey);
  return apiKey ? {
    apiKey,
    addressMapId: clean(value?.addressMapId),
    trackingMapId: clean(value?.trackingMapId),
  } : null;
}

const buildConfig = browserMaps({
  apiKey: import.meta.env?.VITE_GOOGLE_MAPS_API_KEY,
  addressMapId: import.meta.env?.VITE_GOOGLE_MAPS_ADDRESS_MAP_ID,
  trackingMapId: import.meta.env?.VITE_GOOGLE_MAPS_TRACKING_MAP_ID,
});

export async function loadGoogleMapsConfig(read = backendFetch, fallback = buildConfig) {
  try {
    const response = await read('/api/v1/maps/config', {
      cache: 'no-store', signal: AbortSignal.timeout(3500),
    });
    if (response.ok) {
      const body = await response.json();
      // A runtime browser key may belong to a different Google project. Keep its map IDs together.
      return browserMaps(body?.googleMaps) ?? fallback;
    }
  } catch { /* Older or temporarily unreachable backends can still use the build settings. */ }
  return fallback;
}

// undefined while loading, null when only OpenStreetMap is available.
const MapsConfig = createContext<BrowserMaps | null | undefined>(buildConfig);
export const useGoogleMapsConfig = () => useContext(MapsConfig);

export function GoogleMapsConfigProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<BrowserMaps | null>();
  useEffect(() => {
    let current = true;
    void loadGoogleMapsConfig().then(value => { if (current) setSettings(value); });
    return () => { current = false; };
  }, []);

  return <MapsConfig.Provider value={settings}>{children}</MapsConfig.Provider>;
}
