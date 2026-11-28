import { createHmac } from 'node:crypto';

export function isReviewDriver(id: string, email: string) {
  const match = /^SIM-HUB_SUBA-([12])$/.exec(id);
  return !!match && email.trim().toLowerCase() === 'conductor' + match[1] + '@simulation.test';
}

/** Only for the two fictitious drivers in the authenticated review installation. */
export function demoDriverPassword(keyBase64: string | undefined, id: string, email: string) {
  const key = Buffer.from(keyBase64 ?? '', 'base64');
  if (key.length !== 32 || key.toString('base64') !== keyBase64) {
    throw Error('La demo R5 requiere su clave privada de conductores de 32 bytes en Base64.');
  }
  const normalized = email.trim().toLowerCase();
  if (!isReviewDriver(id, normalized)) {
    throw Error('El perfil no pertenece a los conductores ficticios de esta demo.');
  }
  const subject = JSON.stringify(['bolt-demo-r5-driver-v1', id, normalized]);
  return 'Sim-R5-' + createHmac('sha256', key).update(subject).digest('base64url');
}
