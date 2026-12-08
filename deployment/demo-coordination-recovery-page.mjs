import {createHash} from 'node:crypto';

const labels = {
  'password-alone-blocked': 'La contraseña por sí sola deja pendiente el segundo factor.',
  'backup-single-use': 'El código de respaldo se consume una sola vez.',
  'single-custodian-denied': 'Una firma conserva el factor y la sesión anteriores.',
  'two-custodians-accepted': 'Dos custodios de ensayo firman la misma solicitud y el servidor verifica ambas firmas.',
  'old-session-revoked': 'La sesión anterior pierde el acceso.',
  'new-authenticator-required': 'La cuenta debe vincular y verificar el nuevo autenticador.',
  'original-access-revoked': 'El factor anterior queda invalidado.',
  'coordination-after-restart': 'Después de reiniciar el servicio de ensayo, la cuenta entra con el nuevo factor y conserva su rol de Coordinación.',
};

const commonEnd = ['old-session-revoked', 'new-authenticator-required', 'original-access-revoked', 'coordination-after-restart'];
const scenarios = [
  { mode: 'backup', title: 'Conservo un código de respaldo',
    description: 'La cuenta de ensayo usa su contraseña y un respaldo de un solo uso para vincular un autenticador de reemplazo.',
    action: 'Probar con código de respaldo', checks: ['password-alone-blocked', 'backup-single-use', ...commonEnd] },
  { mode: 'custody', title: 'Perdí el iPhone y los códigos',
    description: 'Dos custodios simulados usan claves distintas. El ensayo comprueba qué ocurre con una sola firma y después con las dos.',
    action: 'Probar con dos custodios', checks: ['password-alone-blocked', 'single-custodian-denied', 'two-custodians-accepted', ...commonEnd] },
];

// The page needs only this fixed script. The gateway can allow its exact hash in CSP.
function bindRecoveryForms() {
  const forms = [...document.querySelectorAll('form[data-recovery]')];
  for (const form of forms) {
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (forms.some(item => item.querySelector('button').disabled)) return;
      const section = form.closest('section');
      const status = section.querySelector('[role="status"]');
      const list = section.querySelector('ul');
      const expected = [...list.querySelectorAll('[data-check]')].map(item => item.dataset.check);
      const body = new URLSearchParams(new FormData(form));
      for (const item of forms) item.querySelector('button').disabled = true;
      list.hidden = true;
      status.textContent = 'Comprobando el acceso de la cuenta de ensayo…';
      try {
        const response = await fetch(form.action, {method: 'POST', body, credentials: 'same-origin', redirect: 'error', headers: {Accept: 'application/json'}});
        if (response.status === 429) {
          status.textContent = 'Hay un ensayo en curso o se alcanzó el límite temporal. Espera un momento y vuelve a intentarlo.';
          return;
        }
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (result.mode !== body.get('mode') || !Array.isArray(result.checks) || result.checks.length !== expected.length ||
            !expected.every(id => result.checks.some(check => check?.id === id && check.ok === true))) throw new Error();
        const reference = typeof result.reference === 'string' && /^[0-9a-f]{8}$/i.test(result.reference) ? ' Referencia del ensayo ' + result.reference + '.' : '';
        status.textContent = 'Ensayo completado. ' + expected.length + ' comprobaciones verificadas.' + reference;
        list.hidden = false;
      } catch {
        status.textContent = 'No se pudo verificar el ensayo. Recarga la página para comprobar tu acceso a la demo y vuelve a intentarlo.';
      } finally {
        for (const item of forms) item.querySelector('button').disabled = false;
      }
    });
  }
}

const script = `(${bindRecoveryForms.toString()})();`;
export const recoveryPageScriptHash = `'sha256-${createHash('sha256').update(script).digest('base64')}'`;

function renderScenario({mode, title, description, action, checks}) {
  return `<section aria-labelledby="${mode}-heading"><h2 id="${mode}-heading">${title}</h2><p>${description}</p>
<form method="post" action="/demo/recuperacion-coordinacion" data-recovery><input type="hidden" name="mode" value="${mode}"><button type="submit">${action}</button></form>
<p role="status" aria-atomic="true"></p><ul hidden aria-label="Comprobaciones verificadas">${checks.map(id => `<li data-check="${id}">${labels[id]}</li>`).join('')}</ul></section>`;
}

export function renderRecoveryPage() {
  return `<!doctype html><html lang="es-CO"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Recuperar el acceso a Coordinación · BOLT Demo</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f5f7fa;color:#16233b;font:1rem/1.55 system-ui,-apple-system,sans-serif}main{max-width:46rem;margin:auto;padding:clamp(1rem,4vw,2rem)}
header{padding:.4rem 0 1rem;border-bottom:1px solid #d5dde7}.brand{color:#b3001b;font-weight:800}h1,h2{line-height:1.18}h1{font-size:clamp(1.7rem,6vw,2.3rem);margin:.7rem 0}h2{font-size:1.28rem;margin:0}
p{margin:.65rem 0}section,details{margin:1rem 0;padding:clamp(1rem,4vw,1.4rem);background:#fff;border:1px solid #d5dde7;border-radius:1rem}button{margin:.3rem 0 0;min-height:46px;max-width:100%;padding:.65rem 1rem;border:0;border-radius:.65rem;background:#ae0020;color:#fff;font:inherit;font-weight:700;cursor:pointer}
button:disabled{background:#626c7b;cursor:wait}button:focus-visible,summary:focus-visible{outline:3px solid #174da8;outline-offset:3px}summary{font-weight:700;cursor:pointer;min-height:44px;line-height:1.4;padding:.6rem 0}ul,ol{padding-left:1.4rem;margin-bottom:0}li+li{margin-top:.45rem}
[role=status]:empty{margin:0}[role=status]:not(:empty){border-left:.23rem solid #526a8a;padding:.5rem .75rem;background:#eff3f7}ul{color:#254635}noscript{display:block;padding:.6rem}
</style></head><body><main><header><span class="brand">BOLT Demo</span><h1>Recuperar el acceso a Coordinación</h1>
<p>Prueba qué ocurre al perder el teléfono que usas para entrar a BOLT Admin. Cada botón crea una cuenta temporal separada y ejecuta su recuperación. Tu cuenta y tus sesiones siguen intactas.</p></header>
<noscript>Activa JavaScript en el navegador para ejecutar el ensayo y ver sus comprobaciones.</noscript>
${scenarios.map(renderScenario).join('\n')}
<details><summary>Qué revisar con Muse y la ingeniera</summary><ol>
<li>El titular explica cómo avisaría de la pérdida. Acuerden quién devuelve la llamada por un canal conocido de antemano y qué evidencia de identidad queda en el acta.</li>
<li>Identifiquen a las dos personas autorizadas para firmar y quién cubre sus ausencias. Cada una debe guardar su clave por separado y revisar la solicitud.</li>
<li>Muse puede anotar la referencia y el resultado de cada ensayo. Las firmas de esta página son simuladas. La recuperación de una cuenta real requiere que los custodios designados verifiquen al titular por otro canal.</li>
</ol></details></main><script>${script}</script></body></html>`;
}
