import fs from 'node:fs';
import path from 'node:path';
import { sendDemoEmailOnce } from './demo-alert-monitor.mjs';
import { createSilenceWatch } from './demo-monitor-silence.mjs';

const demoOrigin = 'https://bolt-demo-demo.up.railway.app';
const mailbox = /^[^\s,;<>"@]+@[^\s,;<>"@]+\.[^\s,;<>"@]+$/;
const bogota = new Intl.DateTimeFormat('es-CO', {
  dateStyle: 'long', timeStyle: 'medium', timeZone: 'America/Bogota',
});

function validSender(value) {
  if (typeof value !== 'string' || /[\r\n]/.test(value)) return false;
  const named = /^[^<>,;@\r\n]+\s<([^<>]+)>$/.exec(value);
  return mailbox.test(named ? named[1] : value);
}

export function configureDemoSilenceWatch(env, {origin, privateDir, request = fetch, now = Date.now}) {
  if (!env.BOLT_DEMO_SILENCE_TO) return undefined;
  if (origin !== demoOrigin || env.BOLT_DEMO_EMAIL_ALERTS !== '1' ||
      env.RAILWAY_PROJECT_ID !== 'fa8cef43-906d-43f5-9cb1-1df83719c747' ||
      env.RAILWAY_ENVIRONMENT_ID !== 'dce615d0-3cae-42b2-bb0d-7677cc6c01e9' ||
      env.RAILWAY_SERVICE_ID !== '87ef7d92-002f-42d8-8c6c-09ec48dcce7a' ||
      env.RAILWAY_ENVIRONMENT_NAME !== 'demo' || env.RAILWAY_VOLUME_MOUNT_PATH !== '/data' ||
      env.NODE_TLS_REJECT_UNAUTHORIZED === '0' || !mailbox.test(env.BOLT_DEMO_SILENCE_TO) ||
      !validSender(env.BOLT_CUSTOMER_MAIL_FROM) || !/^[!-~]+$/.test(env.BOLT_RESEND_API_KEY ?? '')) {
    throw Error('INVALID_DEMO_WATCH_CONFIGURATION');
  }
  const root = path.join(privateDir, 'monitor-silence');
  fs.mkdirSync(root, { recursive:true, mode:0o700 });
  const to = env.BOLT_DEMO_SILENCE_TO;
  const from = env.BOLT_CUSTOMER_MAIL_FROM;
  const credentials = { BOLT_MONITOR_RESEND_KEY: env.BOLT_RESEND_API_KEY };
  return createSilenceWatch({file:path.join(root, 'watch.json'), now, async send({id, kind, startedAt}) {
    const test = kind === 'drill';
    const reference = id.slice(0,8).toUpperCase();
    const observation = test
      ? 'El vigilante de la demo detectó 12 minutos sin señal en el canal de ensayo. El monitor habitual continuó con sus comprobaciones.'
      : 'La web de la demo detectó un intervalo de al menos 12 minutos sin recibir la señal programada del monitor. Revisa la última ejecución de monitor-avisos-demo en Railway.';
    const body = JSON.stringify({from, to:[to], subject:`[${test ? 'PRUEBA BOLT DEMO' : 'BOLT DEMO'}] Monitor sin señal · ${reference}`,
      text:`${observation}\n\nReferencia: ${reference}\nInicio del intervalo en Bogotá: ${bogota.format(startedAt)}\n\nPuedes consultar la prueba en ${demoOrigin}/demo/avisos.`});
    await sendDemoEmailOnce(id, body, {env:credentials, root, request, now});
  }});
}
