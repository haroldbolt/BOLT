import { LEGAL_VERSION } from "./legal";

export interface CustomerConfig {
  origin: string;
  secret: string;
  databaseURL?: string;
  legalApproved: boolean;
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
  return {
    origin: url.origin,
    secret: env.BOLT_CUSTOMER_SECRET,
    databaseURL: env.BOLT_CUSTOMER_DATABASE_URL,
    legalApproved: env.BOLT_DEMO_CUSTOMER_ACCOUNTS === "1" && env.BOLT_LEGAL_APPROVED_VERSION === LEGAL_VERSION,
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
