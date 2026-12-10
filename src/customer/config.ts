import { demoCustomerLegal, type CustomerLegalEdition, type LegalDocument } from "./legal";

export interface CustomerConfig {
  origin: string;
  secret: string;
  databaseURL?: string;
  legalApproved: boolean;
  legal?: CustomerLegalEdition;
  resend?: { apiKey: string; from: string };
  smtp?: {
    host: string;
    port: number;
    secure: boolean;
    user: string;
    pass: string;
    from: string;
  };
  google?: { clientId: string; clientSecret: string };
  apple?: { clientId: string; clientSecret: string };
}

function legalDocument(value: unknown): LegalDocument | undefined {
  if (!value || typeof value !== "object") return undefined;
  const doc = value as Partial<LegalDocument>;
  if (typeof doc.title !== "string" || !doc.title.trim() ||
      !Array.isArray(doc.sections) || !doc.sections.length ||
      !doc.sections.every(section => section && typeof section.title === "string" && section.title.trim() &&
        typeof section.text === "string" && section.text.trim())) return undefined;
  return { title: doc.title, sections: doc.sections.map(({ title, text }) => ({ title, text })) };
}

function readOperationalLegal(raw: string | undefined): CustomerLegalEdition | undefined {
  if (!raw?.trim()) return undefined;
  try {
    const edition = JSON.parse(raw) as Partial<CustomerLegalEdition>;
    const { version, documents } = edition;
    const terminos = legalDocument(documents?.terminos);
    const privacidad = legalDocument(documents?.privacidad);
    const eliminacion = legalDocument(documents?.eliminacion);
    if (typeof version === "string" && /^[a-z0-9][a-z0-9._-]{0,79}$/i.test(version) &&
        version !== demoCustomerLegal.version && terminos && privacidad && eliminacion)
      return { version, documents: { terminos, privacidad, eliminacion } };
  } catch {
    // The service diagnostics never print the environment variable.
  }
  throw Error("BOLT_CUSTOMER_LEGAL_DOCUMENTS must contain a production version and three legal documents");
}

export function readCustomerConfig(
  env: NodeJS.ProcessEnv = process.env,
): CustomerConfig | null {
  if (
    !env.BOLT_CUSTOMER_DATABASE_URL ||
    !env.BOLT_CUSTOMER_ORIGIN ||
    !env.BOLT_CUSTOMER_SECRET
  )
    return null;
  const url = new URL(env.BOLT_CUSTOMER_ORIGIN);
  if (
    url.origin !== env.BOLT_CUSTOMER_ORIGIN ||
    (url.protocol !== "https:" &&
      !(env.NODE_ENV !== "production" && url.hostname === "127.0.0.1"))
  )
    throw Error("Customer origin must be an exact HTTPS origin");
  if (env.BOLT_CUSTOMER_SECRET.length < 32)
    throw Error("Customer secret must contain at least 32 random characters");
  const smtp =
    env.BOLT_SMTP_HOST &&
    env.BOLT_SMTP_USER &&
    env.BOLT_SMTP_PASSWORD &&
    env.BOLT_SMTP_FROM
      ? {
          host: env.BOLT_SMTP_HOST,
          port: Number(env.BOLT_SMTP_PORT || 465),
          secure: env.BOLT_SMTP_SECURE !== "false",
          user: env.BOLT_SMTP_USER,
          pass: env.BOLT_SMTP_PASSWORD,
          from: env.BOLT_SMTP_FROM,
        }
      : undefined;
  const resend = env.BOLT_RESEND_API_KEY && env.BOLT_CUSTOMER_MAIL_FROM
    ? { apiKey: env.BOLT_RESEND_API_KEY, from: env.BOLT_CUSTOMER_MAIL_FROM }
    : undefined;
  if (smtp && resend) throw Error("Choose only one customer mail transport");
  const demo = env.BOLT_DEMO_CUSTOMER_ACCOUNTS === "1" && !env.BOLT_PILOT_STORE_IDS && !env.BOLT_PILOT_STORE_ID;
  const legal = demo
    ? demoCustomerLegal
    : readOperationalLegal(env.BOLT_CUSTOMER_LEGAL_DOCUMENTS);
  return {
    origin: url.origin,
    secret: env.BOLT_CUSTOMER_SECRET,
    databaseURL: env.BOLT_CUSTOMER_DATABASE_URL,
    legal,
    legalApproved: !!legal && env.BOLT_LEGAL_APPROVED_VERSION === legal.version,
    smtp,
    resend,
    google:
      env.BOLT_GOOGLE_CLIENT_ID && env.BOLT_GOOGLE_CLIENT_SECRET
        ? {
            clientId: env.BOLT_GOOGLE_CLIENT_ID,
            clientSecret: env.BOLT_GOOGLE_CLIENT_SECRET,
          }
        : undefined,
    apple:
      env.BOLT_APPLE_SERVICE_ID && env.BOLT_APPLE_CLIENT_SECRET
        ? {
            clientId: env.BOLT_APPLE_SERVICE_ID,
            clientSecret: env.BOLT_APPLE_CLIENT_SECRET,
          }
        : undefined,
  };
}
export const customerEmailConfigured = (config?: CustomerConfig | null) =>
  !!(config?.smtp || config?.resend);
export type CustomerSession = {
  user: {
    id: string;
    name: string;
    email: string;
    emailVerified: boolean;
    createdAt: Date;
  };
  session: { id: string; createdAt: Date; expiresAt: Date };
};
