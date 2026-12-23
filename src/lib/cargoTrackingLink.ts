// Cargo Colombia issues opaque customer links. Accept only the two observed
// formats (production and the v3 contract), without credentials or redirects.
const officialLink = /^https:\/\/cargo-tracking\.rappi\.com\.co\/eta\/(?:[0-9a-f]{18}|[0-9a-f]{32})$/;

export function cargoTrackingLink(value: unknown): string | undefined {
  return typeof value === 'string' && officialLink.test(value) ? value : undefined;
}
