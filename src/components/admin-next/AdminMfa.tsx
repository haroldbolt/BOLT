import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { boltAdmin, type AdminMfaChallenge, type AdminSession, type StaffSignIn } from './adminClient';
import { firstPartySessions } from '../../lib/browserSessionPolicy';
import { cookieStaffWorkspace, onAdminRecentVerification } from '../../lib/adminRecentVerification';

function useMfaAction() {
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => () => pending.current?.abort(), []);
  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller; setBusy(true); setError('');
    try { await action(controller.signal); }
    catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'No se pudo verificar el acceso.');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      pending.current = null;
    }
  }
  return { run, busy, error, clearError: () => setError('') };
}

function CodeField({ backup, value, change }: { backup?: boolean; value: string; change: (code: string) => void }) {
  return <label className="ba-mfa-field">
    {backup ? 'Código de respaldo' : 'Código de tu autenticador'}
    <input required type={backup ? 'password' : 'text'} inputMode={backup ? 'text' : 'numeric'}
      autoComplete={backup ? 'off' : 'one-time-code'} autoCapitalize="none" spellCheck={false}
      pattern={backup ? undefined : '[0-9]{6}'} maxLength={backup ? 128 : 6}
      placeholder={backup ? undefined : '6 dígitos'} value={value} onChange={e => change(e.target.value)} />
  </label>;
}

function BackupCodes({ codes, done }: { codes: string[]; done: () => void }) {
  return <section className="ba-mfa">
    <h2>Guarda tus códigos de respaldo</h2>
    <p>Cada código sirve una vez si pierdes el autenticador. Guárdalos en tu gestor de contraseñas antes de continuar. Esta lista se muestra una sola vez.</p>
    <ul aria-label="Códigos de respaldo" className="ba-mfa-codes">{codes.map(code => <li key={code}><code>{code}</code></li>)}</ul>
    <button className="ba-mfa-primary" type="button" onClick={done}>Ya guardé mis códigos</button>
  </section>;
}

type LoginProps = {
  initial: AdminMfaChallenge; finish: (session: StaffSignIn) => void; cancel: () => void;
};

export function AdminMfaLogin(props: LoginProps) {
  const [challenge, setChallenge] = useState(props.initial);
  if (challenge.stage === 'email') return <EmailCodeForm initial={challenge} token={null}
    cancel={props.cancel} verify={async (challenge, code, signal) => {
      const session = await boltAdmin.verifyEmailCode(challenge, code, signal);
      if (!signal.aborted) props.finish(session);
    }} />;
  return <AuthenticatorLogin challenge={challenge} setChallenge={setChallenge} finish={props.finish} cancel={props.cancel} />;
}

function EmailCodeForm({ initial, token, verify, cancel, titleId }: {
  initial: AdminMfaChallenge; token: string | null; titleId?: string; cancel: () => void;
  verify: (challenge: string, code: string, signal: AbortSignal) => Promise<void>;
}) {
  const [challenge, setChallenge] = useState(initial);
  const [code, setCode] = useState('');
  const [resent, setResent] = useState(false);
  const [expired, setExpired] = useState(() => Date.parse(initial.expiresAt) <= Date.now());
  const { run, busy, error } = useMfaAction();
  const hintId = useId();
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setExpired(true); setCode('');
    }, Math.max(0, Date.parse(challenge.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [challenge]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!expired && /^[0-9]{6}$/.test(code)) void run(signal => verify(challenge.challenge, code, signal));
  }
  return <form className="ba-mfa" onSubmit={submit}>
    <h2 id={titleId}>Te enviamos un código a tu correo</h2>
    {expired ? <p role="status">{token ? 'El código venció. Cierra esta ventana y vuelve a guardar para solicitar otro.' : 'El código venció. Vuelve al ingreso para solicitar otro.'}</p> : <>
      <p id={hintId}>Abre tu correo y pega aquí los seis dígitos. El código vence en cinco minutos.</p>
      <label className="ba-mfa-field">Código del correo
        <input required type="text" inputMode="numeric" pattern="[0-9]{6}" maxLength={6}
          autoComplete="one-time-code" placeholder="6 dígitos" aria-describedby={hintId}
          value={code} onChange={event => setCode(event.target.value)} onPaste={event => {
            const digits = event.clipboardData.getData('text').replace(/[\s-]/g, '');
            if (/^[0-9]{6}$/.test(digits)) { event.preventDefault(); setCode(digits); }
          }} />
      </label>
      {resent && <p role="status">Código reenviado. Usa el del correo más reciente.</p>}
      {busy && <p role="status">Procesando la solicitud…</p>}
      {error && <p className="ba-mfa-error" role="alert">{error}</p>}
      <button className="ba-mfa-primary" type="submit" disabled={busy}>{token ? 'Verificar identidad' : 'Entrar'}</button>
      <button className="ba-mfa-secondary" type="button" disabled={busy} onClick={() => {
        void run(async signal => {
          const result = await boltAdmin.resendEmailCode(token, challenge.challenge, signal);
          if (!signal.aborted) { setChallenge(result.mfa); setExpired(false); setResent(true); setCode(''); }
        });
      }}>Reenviar código</button>
    </>}
    <button className="ba-mfa-secondary" type="button" disabled={busy} onClick={cancel}>{token ? 'Cancelar' : 'Volver al ingreso'}</button>
  </form>;
}

function AuthenticatorLogin({ challenge, setChallenge, finish, cancel }: Omit<LoginProps, 'initial'> & {
  challenge: AdminMfaChallenge; setChallenge: (challenge: AdminMfaChallenge) => void;
}) {
  const [ticket, setTicket] = useState('');
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [backup, setBackup] = useState(false);
  const [code, setCode] = useState('');
  const [completed, setCompleted] = useState<StaffSignIn | null>(null);
  const [expired, setExpired] = useState(false);
  const { run, busy, error, clearError } = useMfaAction();
  const unpublishedToken = useRef<string | null>(null);
  useEffect(() => () => {
    if (unpublishedToken.current) void boltAdmin.logout(unpublishedToken.current).catch(() => {});
  }, []);
  useEffect(() => {
    const delay = Date.parse(challenge.expiresAt) - Date.now();
    const timer = window.setTimeout(() => { setExpired(true); setCode(''); setTicket(''); setSetup(null); }, Math.max(0, delay));
    return () => window.clearTimeout(timer);
  }, [challenge]);

  if (completed?.backupCodes?.length) return <BackupCodes codes={completed.backupCodes} done={() => {
    unpublishedToken.current = null; finish(completed);
  }} />;
  if (expired) return <section className="ba-mfa">
    <p role="status">La verificación venció. Ingresa otra vez con tu contraseña.</p>
    <button className="ba-mfa-secondary" type="button" onClick={cancel}>Volver al ingreso</button>
  </section>;
  const enrolling = challenge.stage === 'enroll';
  const needsSetup = enrolling && !setup;

  function submit(e: FormEvent) {
    e.preventDefault();
    void run(async signal => {
      if (needsSetup) {
        const result = await boltAdmin.beginEnrollment(challenge.challenge, ticket.trim(), signal);
        if (!signal.aborted) { setSetup(result); setTicket(''); }
        return;
      }
      const result = await boltAdmin.verifyMfa(challenge.challenge, code.trim(), signal);
      if (signal.aborted) return;
      setCode(''); setSetup(null); setTicket(''); setBackup(false);
      if ('mfa' in result) {
        setExpired(false); setChallenge(result.mfa);
      } else if (result.backupCodes?.length) {
        unpublishedToken.current = firstPartySessions() ? cookieStaffWorkspace : result.token ?? null; setCompleted(result);
      } else finish(result);
    });
  }
  return <form className="ba-mfa" onSubmit={submit}>
    <h2>{enrolling ? 'Vincula tu autenticador' : 'Verifica tu identidad'}</h2>
    {needsSetup && (challenge.ticketRequired ? <>
      <p>Introduce la autorización de vinculación que te entregó la persona responsable de BOLT.</p>
      <label className="ba-mfa-field">Autorización de vinculación<input type="password" autoComplete="off" required
        maxLength={256} value={ticket} onChange={e => setTicket(e.target.value)} /></label>
    </> : <p>Tu código de respaldo fue aceptado. Configura el autenticador con el que entrarás a BOLT Admin.</p>)}
    {setup && <>
      <p>Abre tu aplicación de autenticación, añade una cuenta y escanea el código QR.</p>
      <div className="ba-mfa-qr"><QRCodeSVG value={setup.otpauthUri} size={176} marginSize={4} title="Código QR para vincular BOLT Admin al autenticador" /></div>
      <details><summary>Introducir la clave manualmente</summary>
        <p>Elige una clave basada en tiempo e introduce esta clave en el autenticador.</p><code className="ba-mfa-secret">{setup.secret}</code>
      </details>
    </>}
    {!needsSetup && <>
      {!enrolling && <p>{backup ? 'Usa uno de tus códigos guardados para vincular un nuevo autenticador.' : 'Abre tu autenticador e introduce el código vigente de BOLT Admin.'}</p>}
      <CodeField backup={backup} value={code} change={setCode} />
    </>}
    {error && <p className="ba-mfa-error" role="alert">{error}</p>}
    <button className="ba-mfa-primary" disabled={busy}>{busy ? 'Verificando…' : needsSetup ? 'Configurar autenticador' : 'Verificar código'}</button>
    {!enrolling && <>
      <button type="button" className="ba-mfa-secondary" disabled={busy} onClick={() => { setBackup(!backup); setCode(''); clearError(); }}>
        {backup ? 'Usar el autenticador' : 'Usar un código de respaldo'}</button>
      {backup && <p>Si también perdiste tus códigos, solicita la recuperación asistida a las personas responsables de BOLT.</p>}
    </>}
    <button type="button" className="ba-mfa-secondary" disabled={busy} onClick={cancel}>Volver al ingreso</button>
  </form>;
}

export function AdminMfaMaintenance({ token }: { token: string }) {
  const [confirm, setConfirm] = useState(false);
  const [codes, setCodes] = useState<string[]>([]);
  const { run, busy, error } = useMfaAction();
  if (codes.length) return <BackupCodes codes={codes} done={() => { setConfirm(false); setCodes([]); }} />;
  return <section className="ba-mfa">
    <h2>Códigos de respaldo</h2>
    {confirm
      ? <><p>Al generar otra lista, los códigos anteriores dejan de funcionar.</p>
        <button type="button" className="ba-mfa-primary" disabled={busy} onClick={() => void run(async signal => {
          const result = await boltAdmin.regenerateBackupCodes(token, signal);
          if (!signal.aborted) setCodes(result.backupCodes);
        })}>Generar nuevos códigos</button>
        <button type="button" className="ba-mfa-secondary" disabled={busy} onClick={() => setConfirm(false)}>Cancelar</button></>
      : <button type="button" className="ba-mfa-secondary" onClick={() => setConfirm(true)}>Reemplazar códigos de respaldo</button>}
    {error && confirm && <p role="alert" className="ba-mfa-error">{error}</p>}
  </section>;
}

// Kept outside the active editor, so requesting a fresh factor preserves the unsaved form.
export function AdminMfaStepUp({ token, method, onVerified }: { token: string; method?: AdminSession['mfaMethod']; onVerified: () => void }) {
  const [required, setRequired] = useState(false);
  useEffect(() => onAdminRecentVerification(token, () => setRequired(true)), [token]);
  return required ? <StepUpDialog token={token} method={method} close={() => setRequired(false)} verified={onVerified} /> : null;
}

function StepUpDialog({ token, method, close, verified }: {
  token: string; method?: AdminSession['mfaMethod']; close: () => void; verified: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [code, setCode] = useState('');
  const [emailChallenge, setEmailChallenge] = useState<AdminMfaChallenge | null>(null);
  const title = useId();
  const { run, busy, error } = useMfaAction();
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return <dialog aria-labelledby={title} className="ba-mfa-dialog" ref={dialog} onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
    {emailChallenge ? <EmailCodeForm initial={emailChallenge} token={token} titleId={title} cancel={close}
      verify={async (challenge, value, signal) => {
        await boltAdmin.verifyEmailStepUp(token, challenge, value, signal);
        if (!signal.aborted) { close(); verified(); }
      }} /> : <form className="ba-mfa" onSubmit={e => {
      e.preventDefault();
      void run(async signal => {
        if (method === 'email') {
          const result = await boltAdmin.startEmailStepUp(token, signal);
          if (!signal.aborted) setEmailChallenge(result.mfa);
          return;
        }
        await boltAdmin.stepUp(token, code.trim(), signal);
        if (!signal.aborted) { close(); verified(); }
      });
    }}>
      <h2 id={title}>Confirma tu identidad para guardar</h2>
      {method === 'email' ? <p>Solicita un código en tu correo para autorizar este cambio.</p> : <>
        <p>Introduce un código nuevo de tu autenticador y vuelve a guardar el cambio.</p>
        <CodeField value={code} change={setCode} />
      </>}
      {error && <p role="alert" className="ba-mfa-error">{error}</p>}
      <button className="ba-mfa-primary" disabled={busy}>{method === 'email' ? (busy ? 'Enviando…' : 'Enviar código a mi correo') : (busy ? 'Verificando…' : 'Verificar identidad')}</button>
      <button className="ba-mfa-secondary" type="button" disabled={busy} onClick={close}>Cancelar</button>
    </form>}
  </dialog>;
}
