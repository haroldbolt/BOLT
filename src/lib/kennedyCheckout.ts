import { createHash, timingSafeEqual } from 'node:crypto';
import type { Express, Request } from 'express';
import { urlencoded } from 'express';
import { validateTransportAttributes } from './transportPlanner';
import type { Product } from '../types';

export const kennedyStoreId = 'HUB_KENNEDY';
export const kennedyCabanosSku = 'KEN-CABANOS-4U';
const path = '/prueba-kennedy';
const cookie = '__Host-bolt-kennedy';
const hash = (code: string) => createHash('sha256').update(code).digest('hex');

export function kennedyCheckoutConfig(env: NodeJS.ProcessEnv) {
  const raw = env.BOLT_KENNEDY_CHECKOUT;
  if (!raw) return;
  if (env.BOLT_PILOT_CHECKOUT_ENABLED === '1') throw Error('La prueba de Kennedy requiere el checkout público cerrado.');
  const { inviteHash, expiresAt, sku, parcel, cargoSettings, priceCOP } = JSON.parse(raw);
  if (typeof inviteHash !== 'string' || !/^[a-f0-9]{64}$/.test(inviteHash) ||
      typeof sku !== 'string' || !sku.trim() || typeof expiresAt !== 'string' || !Number.isFinite(Date.parse(expiresAt)) ||
      !validateTransportAttributes(parcel) || parcel.weightGrams + parcel.packagingGrams > 50_000 ||
      (sku === kennedyCabanosSku && (!Number.isSafeInteger(priceCOP) || priceCOP <= 0)) ||
      cargoSettings?.sites?.[kennedyStoreId]?.pickingPointId !== 16959 || cargoSettings.sites[kennedyStoreId].vehicleType !== 'BIKE' ||
      cargoSettings.sites[kennedyStoreId].maxLoadGrams > 50_000) {
    throw Error('La invitación y la capacidad de Cargo de Kennedy deben estar configuradas.');
  }
  return { inviteHash, expiresAt: Date.parse(expiresAt), sku, parcel, cargoSettings, priceCOP };
}

type Config = NonNullable<ReturnType<typeof kennedyCheckoutConfig>>;

export function kennedyCabanosProduct(config: Config | undefined): Partial<Product> | undefined {
  if (config?.sku !== kennedyCabanosSku) return;
  return {
    sku: kennedyCabanosSku, name: 'Cabanos · 4 unidades', brand: 'Bolt Pets',
    species: 'Otros', category: 'Snacks', requiresPrescription: false, storageCondition: 'TEMPERATURA_AMBIENTE',
    temperatureColdChain: false, price: config.priceCOP, presentation: 'Paquete de 4 unidades',
    weightKg: config.parcel.weightGrams / 1000, image: '', description: 'Paquete de cuatro cabanos para la prueba interna de Kennedy.',
    stockByStore: { [kennedyStoreId]: 1 }, reservedStockByStore: {}, bodegaIds: [kennedyStoreId],
    tags: ['cabanos'], status: 'INACTIVE',
    presentaciones: [{ varianteId: 'var-ken-cabanos-4u', nombre: 'Paquete de 4 unidades', sku: kennedyCabanosSku,
      foto: '', bodegaIds: [kennedyStoreId], transport: config.parcel }],
  };
}

function validCode(config: Config, code: unknown) {
  return Date.now() < config.expiresAt && typeof code === 'string' && /^[A-Za-z0-9_-]{32,64}$/.test(code) &&
    timingSafeEqual(Buffer.from(hash(code), 'hex'), Buffer.from(config.inviteHash, 'hex'));
}

export function hasKennedyCheckout(config: Config | undefined, req: Request) {
  if (!config || !req.secure) return false;
  const entries = (req.get('Cookie') ?? '').split(';').map(value => value.trim()).filter(value => value.startsWith(cookie + '='));
  return entries.length === 1 && validCode(config, entries[0].slice(cookie.length + 1));
}

export function mountKennedyCheckout(app: Express, config: Config) {
  app.get(path, (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!req.secure || Date.now() >= config.expiresAt) return res.status(404).end();
    res.type('html').send(`<!doctype html><html lang="es"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1"><title>Bolt Pets · Prueba Kennedy</title>
      <main><h1>Prueba interna de Bolt Pets en Kennedy</h1>
      <form method="post"><label>Código de acceso <input name="code" type="password" required autocomplete="off"></label>
      <button type="submit">Abrir Bolt Cliente</button></form></main></html>`);
  });
  app.post(path, urlencoded({ extended: false, limit: '1kb', parameterLimit: 1 }), (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!req.secure || !validCode(config, req.body?.code)) return res.status(403).type('text').send('Código inválido o vencido.');
    res.cookie(cookie, req.body.code, { maxAge: config.expiresAt - Date.now(), httpOnly: true, secure: true, sameSite: 'strict', path: '/' });
    res.redirect(303, '/');
  });
}
