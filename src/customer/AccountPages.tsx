import { firstPartySessions } from '../lib/browserSessionPolicy';
import { isBoltSplitDeployment, splitCustomerAccountNotice } from '../lib/backendRequest';
import React, { useEffect, useId, useRef, useState } from "react";
import {
  ArrowLeft,
  Zap,
  User,
  MapPin,
  Heart,
  Package,
  LogOut,
  Trash2,
  X,
} from "lucide-react";
import {
  BUSINESS,
  legalDocuments,
  LEGAL_VERSION,
  TURBO_TERMS_SECTION,
  type LegalDocument,
  type LegalKind,
} from "./legal";
import { TURBO_PICKUP_MINUTES } from "../lib/customerTrackingTiming";
import { ACCOUNT_KEYS } from "./data";
import { customerRequest, useCustomer } from "./client";
import { api } from "../lib/api";
import { GUEST_CART_KEY } from "../lib/guestCart";
import { GUEST_ADDRESSES_KEY } from "../lib/guestAddresses";
const button =
  "min-h-12 w-full rounded-2xl px-5 py-3 font-bold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 disabled:opacity-45 disabled:cursor-not-allowed";
const input =
  "mt-1 w-full rounded-xl border border-slate-300 p-3 text-base bg-white";
function Frame({ children, showBack = true }: { children: React.ReactNode; showBack?: boolean }) {
  return (
    <main className="min-h-screen bg-[#faf8f5] px-4 py-6 sm:py-10 text-slate-900">
      <div className="max-w-xl mx-auto">
        {showBack && <a
          className="inline-flex min-h-11 items-center gap-2 text-red-700 font-semibold mb-4"
          href="/"
        >
          <ArrowLeft size={18} />
          Volver a BOLT
        </a>}
        <div className="rounded-3xl bg-white border border-slate-100 shadow-sm p-5 sm:p-8">
          {children}
        </div>
        <footer className="text-xs text-center text-slate-600 flex flex-wrap justify-center gap-4 mt-6">
          <a href="/legal/terminos" className="underline">
            Términos
          </a>
          <a href="/legal/privacidad" className="underline">
            Privacidad
          </a>
          <a href="/eliminar-cuenta" className="underline">
            Eliminar cuenta
          </a>
        </footer>
      </div>
    </main>
  );
}
export function LegalPage({ kind }: { kind: LegalKind }) {
  const { config } = useCustomer();
  const version = config?.legalVersion ?? LEGAL_VERSION;
  const remote = version !== LEGAL_VERSION;
  const [loaded, setLoaded] = useState<{ kind: LegalKind; version: string; doc: LegalDocument | null }>();
  const result = loaded?.kind === kind && loaded.version === version ? loaded : undefined;
  const doc = remote ? result?.doc : legalDocuments[kind];

  useEffect(() => {
    if (!remote) return;
    let active = true;
    void customerRequest(`/api/customer/legal/${kind}`).then(data => {
      if (data.version !== version) throw Error("Legal version changed");
      if (active) setLoaded({ kind, version, doc: data });
    }).catch(() => {
      if (active) setLoaded({ kind, version, doc: null });
    });
    return () => { active = false; };
  }, [kind, remote, version]);

  useEffect(() => {
    if (doc && kind === "terminos" && window.location.hash === `#${TURBO_TERMS_SECTION}`) {
      document.getElementById(TURBO_TERMS_SECTION)?.scrollIntoView();
    }
  }, [doc, kind]);

  if (!doc) return (
    <Frame>
      <p role="status">{result ? "No pudimos cargar el documento vigente. Vuelve a cargar la página." : "Cargando el documento vigente…"}</p>
    </Frame>
  );

  return (
    <Frame>
      <h1 className="text-3xl font-black">{doc.title}</h1>
      <p className="text-xs text-slate-500 mt-3">
        {BUSINESS.brand} · Versión {version}
      </p>
      {config?.legalStatus !== "approved" && (
        <p
          role="status"
          className="rounded-xl bg-yellow-50 p-4 text-amber-900 my-5"
        >
          Borrador pendiente de revisión jurídica y aprobación empresarial. Aún
          no habilita registros reales.
        </p>
      )}
      <div id={remote && kind === "terminos" ? TURBO_TERMS_SECTION : undefined} className="space-y-6 mt-6">
        {kind === "terminos" && !remote && <section id={TURBO_TERMS_SECTION} className="scroll-mt-4 rounded-2xl bg-slate-50 p-4">
          <h2 className="mb-2 text-lg font-bold">Tiempos de entrega Turbo en la demo</h2>
          <p className="text-sm leading-7 text-slate-700">
            Los minutos que ves en el catálogo estiman el trayecto desde la sede asignada hasta tu dirección.
            El contador de seguimiento de {TURBO_PICKUP_MINUTES} minutos empieza cuando el repartidor recibe físicamente los productos en la sede.
            Si tu pedido se divide, cada entrega tiene su propio contador. El plazo comercial se rige por los apartados de cobertura, entregas y retrasos de estos términos.
          </p>
        </section>}
        {doc.sections.map((section) => (
          <section key={section.title}>
            <h2 className="text-lg font-bold mb-2">{section.title}</h2>
            <p className="text-sm leading-7 text-slate-700">{section.text}</p>
          </section>
        ))}
      </div>
      {kind === "eliminacion" && (
        <a
          href="/cuenta?accion=eliminar"
          className={`${button} inline-block text-center bg-red-600 text-white mt-6`}
        >
          Iniciar solicitud de eliminación
        </a>
      )}
    </Frame>
  );
}
export type AccountAccessMode = "register" | "login";
type AccessMode = AccountAccessMode | "verify" | "forgot" | "reset";
type AccountProvider = "google" | "apple";

function accountAccessURL(params: Record<string, string> = {}, returnToCheckout = false) {
  const query = new URLSearchParams(params);
  if (returnToCheckout) query.set("volver", "checkout");
  const search = query.toString();
  return search ? `/cuenta?${search}` : "/cuenta";
}

export function storefrontAccessMode(params: URLSearchParams): AccountAccessMode | null {
  const access = params.get("acceso");
  return access === "registro" ? "register" : access === "ingresar" ? "login" : null;
}

function storefrontAccessURL(mode: AccountAccessMode, params: Record<string, string>) {
  return `/?${new URLSearchParams({ acceso: mode === "register" ? "registro" : "ingresar", ...params })}`;
}

function authorizationNotice(params: URLSearchParams) {
  if (!params.has("error")) return "";
  if (params.get("error") === "INVALID_TOKEN") {
    return "Este enlace venció o ya se usó. Solicita uno nuevo para cambiar tu contraseña.";
  }
  if (params.get("proveedor") === "google" &&
      params.getAll("error").some(code => ["unable_to_get_user_info", "issuer_mismatch", "invalid_code"].includes(code))) {
    return "Esta vez no pudimos verificar tu identidad con Google. Intenta más tarde o usa otro método que ya tengas vinculado.";
  }
  return "No se completó la autorización. Intenta nuevamente con tu método de acceso original.";
}

function initialAccessMode(params: URLSearchParams): AccessMode {
  if (params.has("token")) return "reset";
  if (params.get("error") === "INVALID_TOKEN") return "forgot";
  if (params.get("modo") === "registro") return "register";
  if (params.get("modo") === "ingresar" || params.has("verificado") || params.has("eliminada") || params.has("error")) return "login";
  return "register";
}

const accessCopy: Record<AccessMode, { title: string; description: string }> = {
  register: { title: "Crea tu cuenta", description: "" },
  verify: { title: "Revisa tu correo", description: "Abre el enlace de BOLT para verificar tu correo antes de iniciar sesión." },
  login: { title: "Inicia sesión", description: "Usa el mismo método con el que creaste tu cuenta, desde cualquier dispositivo." },
  forgot: { title: "Recupera tu acceso", description: "Te enviaremos un enlace para crear una nueva contraseña." },
  reset: { title: "Crea una nueva contraseña", description: "Elige una contraseña que puedas recordar." },
};
const submitText = {
  register: "Crear cuenta",
  login: "Iniciar sesión",
  forgot: "Enviar enlace de recuperación",
  reset: "Guardar contraseña",
};

type InlineAccess = {
  startMode: AccountAccessMode;
  titleId: string;
  onDismiss: () => void;
};

export function AccountAccessDialog({ startMode, onDismiss }: Omit<InlineAccess, "titleId">) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return (
    <dialog ref={dialog} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); onDismiss(); }}
      className="fixed inset-x-0 bottom-0 top-auto m-0 max-h-[calc(100dvh-1rem)] w-full max-w-none overflow-y-auto overscroll-contain rounded-t-3xl border-0 bg-white text-slate-900 shadow-2xl backdrop:bg-slate-950/60 sm:inset-0 sm:m-auto sm:max-h-[90dvh] sm:max-w-md sm:rounded-3xl">
      <div className="relative p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:p-7">
        <button type="button" onClick={onDismiss} aria-label="Cerrar acceso a mi cuenta"
          className="absolute right-4 top-4 grid size-11 place-items-center rounded-full bg-slate-100 text-slate-700 hover:bg-slate-200 focus-visible:outline-2 focus-visible:outline-red-600">
          <X size={21} aria-hidden="true" />
        </button>
        <AccountPage inline={{ startMode, titleId, onDismiss }} />
      </div>
    </dialog>
  );
}

export function AccountPage({ inline }: { inline?: InlineAccess } = {}) {
  const customer = useCustomer();
  const { user, config } = customer;
  const params = new URLSearchParams(window.location.search);
  const returnToCheckout = !inline && params.get("volver") === "checkout";
  const [mode, setMode] = useState(() => inline?.startMode ?? initialAccessMode(params));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(() => params.has("eliminada")
    ? "Tu cuenta fue eliminada. Los registros sujetos a retención se conservan según la política."
    : params.has("verificado") ? "Correo verificado. Ya puedes iniciar sesión." : "");
  const [failure, setFailure] = useState(() => authorizationNotice(params));
  const [acceptedVersion, setAcceptedVersion] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [name, setName] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [mode]);

  function showMode(next: AccessMode) {
    setMode(next);
    setNotice("");
    setFailure("");
    setPassword("");
    setPasswordVisible(false);
  }

  const action = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setNotice("");
    setFailure("");
    try {
      await fn();
    } catch (error) {
      if (mode === "reset" && (error as { code?: string })?.code === "INVALID_TOKEN") {
        history.replaceState(null, "", accountAccessURL({}, returnToCheckout));
        showMode("forgot");
        setFailure("Este enlace venció o ya se usó. Solicita uno nuevo para cambiar tu contraseña.");
      } else {
        setFailure(error instanceof Error ? error.message : "No pudimos completar la solicitud. Intenta de nuevo.");
      }
    } finally {
      setBusy(false);
    }
  };

  if (isBoltSplitDeployment()) return (
    <Frame>
      <h1 className="text-3xl font-black">Compra como invitado</h1>
      <p className="mt-3 text-slate-600">{splitCustomerAccountNotice}</p>
      <a className={`${button} mt-6 inline-block bg-red-700 text-white`} href="/">Volver a BOLT</a>
    </Frame>
  );
  if (user && mode !== "reset") return <AccountHome returnToCheckout={returnToCheckout} />;

  const registering = mode === "register";
  const canRegister = config?.registrationEnabled === true;
  const accepted = !!config?.legalVersion && acceptedVersion === config.legalVersion;
  const registrationBlocked = registering && (!canRegister || !accepted);
  const providers = registering || mode === "login"
    ? (["google", "apple"] as const).filter(provider => config?.[provider])
    : [];
  const applePending = mode === "login" && config?.configured && !config.apple;
  const googleRegistration = registering && config?.google;
  const consent = { version: config?.legalVersion, terms: accepted, privacy: accepted, marketing: false };
  const accountURL = accountAccessURL({}, returnToCheckout);
  const social = (provider: AccountProvider) => action(async () => {
    const errorCallbackURL = inline
      ? storefrontAccessURL(registering ? "register" : "login", { proveedor: provider })
      : accountAccessURL({ proveedor: provider, ...(registering ? { modo: "registro" } : {}) }, returnToCheckout);
    const result = await customerRequest("/api/customer-auth/sign-in/social", {
      provider,
      callbackURL: inline ? "/" : accountURL,
      errorCallbackURL,
      newUserCallbackURL: returnToCheckout ? accountURL : "/",
      requestSignUp: registering,
      disableRedirect: true,
      ...(registering ? { additionalData: { legalConsent: consent } } : {}),
    });
    if (!result.url) throw Error("El proveedor no devolvió una autorización válida.");
    const url = new URL(result.url);
    const allowed = provider === "google" ? "accounts.google.com" : "appleid.apple.com";
    if (url.protocol !== "https:" || url.hostname !== allowed) throw Error("Destino de autorización no permitido");
    window.location.assign(url.href);
  });

  const submit = () => action(async () => {
    switch (mode) {
      case "register":
        await customerRequest("/api/customer-auth/sign-up/email", {
          name, email, password, legalConsent: consent,
          callbackURL: inline
            ? storefrontAccessURL("login", { verificado: "1" })
            : accountAccessURL({ verificado: "1" }, returnToCheckout),
        });
        showMode("verify");
        setNotice("Si el registro se completa, recibirás un correo de bienvenida para verificar tu cuenta.");
        break;
      case "login":
        await customerRequest("/api/customer-auth/sign-in/email", { email, password, rememberMe: true });
        await customer.refresh();
        break;
      case "forgot":
        await customerRequest("/api/customer-auth/request-password-reset", { email, redirectTo: accountURL });
        setNotice("Si existe una cuenta con ese correo, te enviaremos un enlace válido por 15 minutos.");
        break;
      case "reset":
        await customerRequest("/api/customer-auth/reset-password", { token: params.get("token"), newPassword: password });
        history.replaceState(null, "", accountURL);
        showMode("login");
        await customer.refresh();
        setNotice("Contraseña actualizada. Inicia sesión nuevamente.");
        break;
    }
  });

  const providerButton = (provider: AccountProvider, pending = false) => (
    <button key={provider} type="button" disabled={busy || registrationBlocked || pending} onClick={() => void social(provider)}
      aria-describedby={provider === "google" && registering ? "bolt-google-hint" : undefined}
      className={`${button} relative flex items-center justify-center px-11 text-sm bg-white text-slate-900 hover:bg-slate-50 ${googleRegistration && provider === "google"
        ? "border-2 border-slate-800"
        : "border border-slate-400"}`}>
      <img src={`/assets/auth/${provider}.svg`} alt="" width="20" height="20" className="absolute left-4 size-5 object-contain" />
      <span>{registering ? "Registrarme con" : "Iniciar sesión con"} {provider === "google" ? "Google" : "Apple"}
        {pending && <small className="block text-xs font-medium">Próximamente</small>}
      </span>
    </button>
  );
  const emailForm = mode !== "verify" && (
    <form className={providers.length && !googleRegistration ? "mt-5 border-t border-slate-200 pt-4" : "mt-4"}
      aria-busy={busy} onSubmit={event => { event.preventDefault(); void submit(); }}>
      <fieldset className="space-y-4" disabled={busy || !config?.email || (registering && !canRegister)}>
        {providers.length > 0 && !googleRegistration && <legend className="mb-3 text-sm font-semibold text-slate-700">O usa tu correo y contraseña</legend>}
        {registering && (
          <label className="block text-sm font-semibold">
            Nombre
            <input className={input} name="name" value={name} onChange={event => setName(event.target.value)} autoComplete="name" maxLength={100} required />
          </label>
        )}
        {mode !== "reset" && (
          <label className="block text-sm font-semibold">
            Correo electrónico
            <input className={input} type="email" name="email" value={email} onChange={event => setEmail(event.target.value)}
              autoComplete={mode === "login" ? "username" : "email"} autoCapitalize="none" maxLength={254} required />
          </label>
        )}
        {mode !== "forgot" && (
          <div>
            <label htmlFor="bolt-access-password" className="block text-sm font-semibold">Contraseña</label>
            <div className="relative">
              <input id="bolt-access-password" className={`${input} pr-24`} name="password" type={passwordVisible ? "text" : "password"}
                value={password} onChange={event => setPassword(event.target.value)} autoCapitalize="none" spellCheck={false}
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                aria-describedby={mode === "login" ? undefined : "bolt-password-hint"} minLength={mode === "login" ? 1 : 12} maxLength={128} required />
              <button type="button" onClick={() => setPasswordVisible(visible => !visible)} aria-controls="bolt-access-password"
                aria-label={passwordVisible ? "Ocultar contraseña" : "Mostrar contraseña"}
                className="absolute inset-y-1 right-1 min-h-11 rounded-lg px-3 text-sm font-bold text-red-700 focus-visible:outline-2 focus-visible:outline-red-700">
                {passwordVisible ? "Ocultar" : "Mostrar"}
              </button>
            </div>
            {mode !== "login" && <p id="bolt-password-hint" className="mt-1 text-xs text-slate-600">Usa al menos 12 caracteres. Puedes escribir una frase.</p>}
          </div>
        )}
        <button type="submit" disabled={registrationBlocked} className={`${button} ${providers.length
          ? "border border-red-700 bg-white text-red-800 hover:bg-red-50"
          : "bg-red-700 text-white hover:bg-red-800"}`}>
          {busy ? "Un momento…" : submitText[mode]}
        </button>
      </fieldset>
    </form>
  );

  const Heading = inline ? "h2" : "h1";
  const content = (
    <>
      {!inline && <div className="flex items-center gap-3 rounded-2xl bg-red-700 p-3 text-white">
        <img src="/assets/aistudio/Bolt_Pets_logo_original__1__ce47c0d5.jpg" alt="" width="44" height="44"
          className="size-11 rounded-xl border-2 border-amber-300 object-cover" />
        <span className="text-xl font-black tracking-tight">Bolt Pets</span>
        <Zap className="ml-auto size-7 text-amber-300" fill="currentColor" aria-hidden="true" />
      </div>}
      <Heading id={inline?.titleId} ref={heading} tabIndex={-1}
        className={`text-3xl font-black tracking-tight ${inline ? "pr-12" : "mt-5 sm:text-4xl"}`}>
        {accessCopy[mode].title}
      </Heading>
      {accessCopy[mode].description && <p className="mt-2 text-sm leading-relaxed text-slate-700">{accessCopy[mode].description}</p>}
      {config?.google && registering && (
        <p id="bolt-google-hint" className="mt-2 text-sm text-slate-700">Usa tu cuenta de Gmail.</p>
      )}
      {notice && <p role="status" className="my-4 rounded-xl bg-blue-50 p-4 text-sm text-slate-900">{notice}</p>}
      {failure && <p role="alert" className="my-4 rounded-xl bg-red-50 p-4 text-sm text-red-800">{failure}</p>}
      {!customer.loading && !config?.configured && (
        <p role="status" className="my-4 rounded-xl bg-amber-50 p-4 text-sm text-amber-950">
          El acceso a cuentas está en preparación. Puedes explorar el catálogo como invitado.
        </p>
      )}
      {registering && config?.configured && !canRegister && (
        <p role="status" className="my-4 rounded-xl bg-amber-50 p-4 text-sm text-amber-950">
          El registro de cuentas nuevas sigue en preparación. Si ya tienes cuenta, puedes iniciar sesión.
        </p>
      )}
      {registering && <Consent accepted={accepted} disabled={busy || !canRegister}
        onChange={checked => setAcceptedVersion(checked ? config?.legalVersion ?? null : null)} />}
      {googleRegistration ? (
        <>
          <div className="mt-4">{providerButton("google")}</div>
          {(config.email || config.apple) && (
            <details className="mt-2 text-sm text-slate-700">
              <summary className="min-h-11 cursor-pointer content-center font-semibold">Más opciones de registro</summary>
              {config.apple && providerButton("apple")}
              {config.email && emailForm}
            </details>
          )}
        </>
      ) : (
        <>
          {(providers.length > 0 || applePending) && <div className="mt-4 space-y-2">
            {providers.map(provider => providerButton(provider))}
            {applePending && providerButton("apple", true)}
          </div>}
          {emailForm}
        </>
      )}

      {registering && (
        <p className="flex flex-wrap items-center gap-x-2 text-sm text-slate-700">
          ¿Ya tienes cuenta?
          <button type="button" disabled={busy} onClick={() => showMode("login")} className="min-h-11 font-bold text-red-700 underline">Iniciar sesión</button>
        </p>
      )}

      {mode === "login" && (
        <button type="button" disabled={busy} onClick={() => showMode("forgot")} className="mt-1 min-h-11 text-sm font-bold text-red-700 underline">
          Olvidé mi contraseña
        </button>
      )}
      {mode === "login" && (
        <button type="button" disabled={busy} onClick={() => showMode("register")} className="mt-2 block min-h-11 text-sm font-bold text-red-700 underline">
          Crear una cuenta
        </button>
      )}
      {(mode === "verify" || mode === "forgot") && (
        <button type="button" disabled={busy} onClick={() => showMode("login")} className="mt-2 min-h-11 text-sm font-bold text-red-700 underline">
          Ir a iniciar sesión
        </button>
      )}
      {inline ? <button type="button" onClick={inline.onDismiss} className="mx-auto mt-4 flex min-h-11 items-center text-sm font-semibold text-slate-700 underline">
        Seguir como invitado
      </button> : <a href={returnToCheckout ? "/checkout" : "/"} className="mt-4 flex min-h-11 items-center justify-center text-center text-sm font-semibold text-slate-700 underline">
        {returnToCheckout ? "Continuar el pedido como invitado" : "Seguir como invitado"}
      </a>}
    </>
  );
  return inline ? content : <Frame showBack={!registering}>{content}</Frame>;
}
function Consent(p: {
  accepted: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="mt-4 flex min-h-11 items-start gap-3 text-sm leading-relaxed">
      <input
        type="checkbox"
        checked={p.accepted}
        disabled={p.disabled}
        onChange={(e) => p.onChange(e.target.checked)}
        className="mt-0.5 size-5 shrink-0 accent-red-600"
      />
      <span>
        Acepto los{" "}
        <a
          target="_blank"
          rel="noopener"
          className="underline text-red-700"
          href="/legal/terminos"
        >
          Términos y Condiciones
        </a>
        {" "}y autorizo el tratamiento de mis datos según la{" "}
        <a
          target="_blank"
          rel="noopener"
          className="underline text-red-700"
          href="/legal/privacidad"
        >
          Política de Privacidad
        </a>
        .
      </span>
    </label>
  );
}
function AccountHome({ returnToCheckout }: { returnToCheckout: boolean }) {
  const { user, refresh, accountStorage, config } = useCustomer();
  const [name, setName] = useState(user!.name),
    [phone, setPhone] = useState(user!.phone),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(
      new URLSearchParams(location.search).has("importado")
        ? "Datos de invitado importados. Los originales siguen en este dispositivo."
        : "",
    ),
    [error, setError] = useState(() => authorizationNotice(new URLSearchParams(location.search))),
    [newEmail, setNewEmail] = useState(""),
    [orders, setOrders] = useState<any[]>([]),
    [guestOrders, setGuestOrders] = useState<any[]>([]),
    [deleteOpen, setDeleteOpen] = useState(
      new URLSearchParams(location.search).get("accion") === "eliminar",
    );
  useEffect(() => {
    customerRequest("/api/customer/orders")
      .then(setOrders)
      .catch(() => setError("No pudimos consultar tus pedidos."));
    api
      .getGuestOrders()
      .then(setGuestOrders)
      .catch(() => {});
  }, []);
  const action = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      await fn();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const migrate = (checkout = false) =>
    action(async () => {
      const payload: Record<string, string> = {};
      const keys = checkout ? [GUEST_CART_KEY, GUEST_ADDRESSES_KEY] : ACCOUNT_KEYS;
      for (const key of keys) {
        const raw = localStorage.getItem(key);
        if (raw !== null) payload[key] = raw;
      }
      const fingerprint = Array.from(
        new Uint8Array(
          await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(JSON.stringify(payload)),
          ),
        ),
      )
        .map((n) => n.toString(16).padStart(2, "0"))
        .join("");
      const importKey = `bolt_import_${user!.id}_${fingerprint}`;
      let importId = sessionStorage.getItem(importKey);
      if (!importId) {
        importId = crypto.randomUUID();
        sessionStorage.setItem(importKey, importId);
      }
      await customerRequest("/api/customer/import", { importId, payload });
      window.location.assign(checkout ? "/checkout" : "/cuenta?importado=1");
    });
  return (
    <Frame>
      <p className="text-red-600 font-black">BOLT by Agrocentro</p>
      <h1 className="text-3xl font-black mt-4">Mi cuenta</h1>
      <p className="text-slate-600 mt-2 break-words">{user!.email}</p>
      {notice && (
        <p role="status" className="my-4 rounded-xl bg-blue-50 p-4">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="my-4 rounded-xl bg-red-50 p-4 text-red-800">
          {error}
        </p>
      )}
      {returnToCheckout && <section aria-label="Regreso al pedido" className="mt-5 space-y-3 rounded-2xl border border-red-100 bg-red-50 p-4">
        <h2 className="font-bold">Continúa tu pedido</h2>
        <button type="button" disabled={busy || accountStorage?.hasUnsaved()} onClick={() => void migrate(true)}
          className={`${button} bg-red-700 text-white`}>
          Usar mi carrito y dirección de invitado
        </button>
        <a href="/checkout" className="inline-flex min-h-11 items-center text-sm font-bold text-red-700 underline">Volver con mi carrito de cuenta</a>
      </section>}
      <form
        className="space-y-4 mt-6"
        onSubmit={(e) => {
          e.preventDefault();
          void action(async () => {
            await customerRequest(
              "/api/customer/profile",
              { name, phone },
              "PATCH",
            );
            await refresh();
            setNotice("Datos guardados en tu cuenta.");
          });
        }}
      >
        <label className="block text-sm font-bold">
          Nombre
          <input
            className={input}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={100}
            autoComplete="name"
          />
        </label>
        <label className="block text-sm font-bold">
          Teléfono{" "}
          <span className="font-normal text-slate-500">(opcional)</span>
          <input
            className={input}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            maxLength={30}
            autoComplete="tel"
            type="tel"
          />
        </label>
        <button disabled={busy} className={`${button} bg-red-600 text-white`}>
          Guardar mis datos
        </button>
      </form>
      <form
        className="mt-5 space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void action(async () => {
            await customerRequest("/api/customer-auth/change-email", {
              newEmail,
              callbackURL: "/cuenta",
            });
            setNotice(
              "Confirma el cambio desde tu correo actual y después verifica el nuevo. Tu dirección no cambia hasta completar la verificación.",
            );
          });
        }}
      >
        <label className="block text-sm font-bold">
          Cambiar correo electrónico
          <input
            className={input}
            type="email"
            autoComplete="email"
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            required
          />
        </label>
        <button
          disabled={busy || !config?.email}
          className={`${button} border border-slate-300`}
        >
          Solicitar cambio de correo
        </button>
      </form>
      <section className="mt-5 space-y-3">
        <h2 className="font-bold">Métodos de acceso</h2>
        <p className="text-sm text-slate-600">
          Métodos vinculados:{" "}
          {user!.providers
            ?.map((p) =>
              p === "credential"
                ? "Correo"
                : p === "apple"
                  ? "Apple"
                  : "Google",
            )
            .join(", ") || "Consulta pendiente"}
          . Un correo coincidente no vincula cuentas automáticamente.
        </p>
        {(["google", "apple"] as const)
          .filter((p) => !user!.providers?.includes(p))
          .map((provider) => (
            <button
              key={provider}
              disabled={busy || !config?.[provider]}
              className={`${button} border border-slate-300`}
              onClick={() =>
                void action(async () => {
                  const result = await customerRequest(
                    "/api/customer-auth/link-social",
                    {
                      provider,
                      callbackURL: "/cuenta",
                      errorCallbackURL: accountAccessURL({ proveedor: provider }),
                    },
                  );
                  const url = new URL(result.url);
                  if (
                    url.protocol !== "https:" ||
                    url.hostname !==
                      (provider === "google"
                        ? "accounts.google.com"
                        : "appleid.apple.com")
                  )
                    throw Error("Destino no permitido");
                  window.location.assign(url.href);
                })
              }
            >
              Vincular {provider === "google" ? "Google" : "Apple"}
              {!config?.[provider] ? " · Próximamente" : ""}
            </button>
          ))}
      </section>
      <section className="border-y border-slate-100 py-5 my-6 space-y-3">
        <h2 className="font-bold">Tus datos, en tus dispositivos</h2>
        <p className="text-sm text-slate-600">
          Puedes importar el carrito, direcciones y listas de este navegador. No
          se borrarán los originales. Si una presentación está en ambos
          carritos, se conserva la mayor cantidad, sin sumarla dos veces.
        </p>
        <button
          disabled={busy || accountStorage?.hasUnsaved()}
          onClick={() => void migrate()}
          className={`${button} bg-yellow-100 text-red-900`}
        >
          Importar mis datos de invitado
        </button>
        <a
          href="/?cuenta=direcciones"
          className="flex gap-2 items-center min-h-12 text-red-700 font-bold"
        >
          <MapPin size={20} />
          Administrar mis direcciones
        </a>
        <a
          href="/?cuenta=favoritos"
          className="flex gap-2 items-center min-h-12 text-red-700 font-bold"
        >
          <Heart size={20} />
          Ver mis favoritos
        </a>
      </section>
      <section className="space-y-3">
        <h2 className="font-bold text-lg">Mis pedidos</h2>
        {orders.length === 0 ? (
          <p className="text-sm text-slate-600">
            Todavía no tienes pedidos vinculados.
          </p>
        ) : (
          orders.map((order) => (
            <a
              className="block border border-slate-200 p-4 rounded-xl text-sm"
              key={order.id}
              href={`/pedido/${encodeURIComponent(order.id)}`}
            >
              {order.purchaseCode || order.code || order.id} ·{" "}
              {order.fulfillmentStatus}
            </a>
          ))
        )}
        {guestOrders
          .filter((o) => !orders.some((x) => x.id === o.id))
          .map((order) => (
            <div className="border rounded-xl p-3 text-sm" key={order.id}>
              <p>
                Compra de invitado en este dispositivo:{" "}
                {order.purchaseCode || order.id}
              </p>
              {firstPartySessions() && <p>Al vincularla, necesitarás iniciar sesión en tu cuenta para consultarla. Se retirará el acceso de invitado a esta compra en todos los dispositivos.</p>}
              <button
                disabled={busy}
                className="text-red-700 underline min-h-11"
                onClick={() =>
                  void action(async () => {
                    await api.linkGuestOrder(order.id, user!.id);
                    setOrders(await customerRequest("/api/customer/orders"));
                    setNotice("Compra vinculada mediante su acceso privado.");
                  })
                }
              >
                Vincular esta compra a mi cuenta
              </button>
            </div>
          ))}
        <a
          href="/recuperar-seguimiento"
          className="underline text-sm text-red-700 block min-h-11 py-2"
        >
          Recuperar acceso privado a una compra anterior
        </a>
      </section>
      <section className="border-t mt-5 pt-5">
        <h2 className="font-bold mb-3">Comunicaciones</h2>
        <label className="flex gap-3 text-sm">
          <input
            type="checkbox"
            className="size-5 accent-red-600"
            checked={user!.marketing}
            disabled={busy}
            onChange={(e) => {
              const enabled = e.target.checked;
              void action(async () => {
                await customerRequest(
                  "/api/customer/communications",
                  { enabled },
                  "PUT",
                );
                await refresh();
                setNotice("Preferencia guardada.");
              });
            }}
          />
          Quiero recibir promociones y novedades de Bolt
        </label>
      </section>
      <button
        disabled={busy || accountStorage?.hasUnsaved()}
        className={`${button} border border-slate-300 mt-6 flex justify-center gap-2`}
        onClick={() =>
          void action(async () => {
            await customerRequest("/api/customer-auth/sign-out", {});
            await refresh();
          })
        }
      >
        <LogOut size={18} />
        Cerrar sesión
      </button>
      <button
        className="text-red-700 underline min-h-12 mt-3"
        onClick={() => setDeleteOpen(!deleteOpen)}
      >
        Eliminar cuenta permanentemente
      </button>
      {deleteOpen && (
        <section className="rounded-2xl bg-red-50 p-4 space-y-3">
          <h2 className="font-bold">Eliminar mi cuenta</h2>
          <p className="text-sm">
            Se eliminarán tu perfil, direcciones sincronizadas, favoritos y
            accesos. Los documentos comerciales sujetos a retención se conservan
            con acceso restringido. No se cancelan tus pedidos.{" "}
            <a className="underline" href="/legal/eliminacion">
              Consulta los detalles
            </a>
            .
          </p>
          <p className="text-sm">
            Te enviaremos un enlace privado a tu correo verificado para
            confirmar la solicitud.
          </p>
          <button
            disabled={busy || !config?.email}
            onClick={() =>
              void action(async () => {
                await customerRequest("/api/customer-auth/delete-user", {
                  callbackURL: "/cuenta?eliminada=1",
                });
                setNotice(
                  "Revisa tu correo para confirmar la eliminación. La solicitud aún no está completada.",
                );
              })
            }
            className={`${button} bg-red-700 text-white`}
          >
            Solicitar eliminación permanente
          </button>
        </section>
      )}
    </Frame>
  );
}
