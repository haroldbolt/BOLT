import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const custodianPath = '/demo/claves-custodios';

// The same standalone HTML can be used offline. Only its fixed inline script may run.
export function loadCustodianPage() {
  const html = readFileSync(new URL('./demo-custodian.html', import.meta.url), 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
  if (scripts.length !== 1) throw Error('La página de custodia debe contener un único script integrado.');
  const hash = createHash('sha256').update(scripts[0][1]).digest('base64');
  const policy = `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`;
  return { html, policy };
}
