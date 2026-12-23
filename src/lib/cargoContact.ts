// Shared by the checkout and the server. Only the server builds a Cargo request.
type Contact = { name?: unknown; phone?: unknown; email?: unknown };
export type CargoContactField = keyof Contact;
type CargoContactResult =
  | { ok: false; field: CargoContactField; error: string }
  | { ok: true; contact: { first_name: string; last_name: string; phone: string; phone_country_code: '57'; email: string } };

function clean(value: unknown) {
  // Invisible direction marks and spaces can travel with iPhone contacts.
  return typeof value === 'string' ? value.normalize('NFC').replace(/[\u200B\u200E\u200F\u2060\uFEFF]/g, '').trim() : '';
}

export function validateCargoContact(customer?: Contact | null): CargoContactResult {
  const [firstName, ...parts] = clean(customer?.name).split(/\s+/);
  if (!firstName || !parts.length) {
    return { ok: false, field: 'name', error: 'Escribe el nombre y el apellido de quien recibe el pedido.' };
  }
  if (firstName.length < 3) {
    return { ok: false, field: 'name', error: 'Para esta entrega, el primer nombre debe tener al menos tres caracteres. Incluye también el apellido.' };
  }
  const lastName = parts.join(' ');
  if (firstName.length > 255 || lastName.length > 255) {
    return { ok: false, field: 'name', error: 'El nombre y el apellido admiten hasta 255 caracteres cada uno.' };
  }
  const phone = clean(customer?.phone).replace(/[\s().\u2010\u2011\u2012\u2013-]/g, '')
    .replace(/^(?:\+|00)?57(?=3\d{9}$)/, '');
  if (!/^3\d{9}$/.test(phone)) {
    return { ok: false, field: 'phone', error: 'Escribe un celular colombiano de 10 dígitos que empiece por 3. Puedes incluir +57.' };
  }
  const email = clean(customer?.email);
  if (email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, field: 'email', error: 'Escribe un correo completo, por ejemplo nombre@ejemplo.com.' };
  }
  return { ok: true, contact: {
    email, phone, phone_country_code: '57', first_name: firstName, last_name: lastName,
  } };
}
