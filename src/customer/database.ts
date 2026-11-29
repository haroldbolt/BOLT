import { Pool } from "pg";
import { Kysely, PostgresDialect, sql } from "kysely";
export type CustomerDB = Kysely<any>;
export function connectCustomerDatabase(connectionString: string): CustomerDB {
  // TLS settings belong to the connection URL/certificate configuration; never disable verification.
  return new Kysely({
    dialect: new PostgresDialect({
      pool: new Pool({
        connectionString,
        max: 8,
        connectionTimeoutMillis: 5000,
        application_name: "bolt-customer",
      }),
    }),
  });
}
export async function assertCustomerSchema(db: CustomerDB) {
  const row = await db
    .selectFrom("customer_schema")
    .select("version")
    .where("id", "=", 1)
    .executeTakeFirst();
  if (row?.version !== 2)
    throw Error(
      "Customer database migration required: run customer:migrate explicitly",
    );
}
export async function assertRestrictedCustomerRole(db: CustomerDB) {
  const result = await sql<{ unsafe: boolean }>`select rolsuper or rolbypassrls as unsafe from pg_roles where rolname = current_user`.execute(db);
  if (result.rows[0]?.unsafe !== false) throw Error("Customer database requires a restricted role without BYPASSRLS");
}
export const customerSchemaSQL = `
CREATE TABLE IF NOT EXISTS customer_schema (id integer PRIMARY KEY CHECK(id=1), version integer NOT NULL, migrated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS customer_data (user_id text PRIMARY KEY REFERENCES customer_user(id) ON DELETE CASCADE, revision integer NOT NULL DEFAULT 0, payload jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS customer_order_links (order_id text PRIMARY KEY, user_id text NOT NULL REFERENCES customer_user(id) ON DELETE CASCADE, linked_at timestamptz NOT NULL DEFAULT now(), evidence text NOT NULL CHECK(evidence='guest-capability'));
CREATE INDEX IF NOT EXISTS customer_order_links_user ON customer_order_links(user_id);
CREATE TABLE IF NOT EXISTS customer_imports (user_id text REFERENCES customer_user(id) ON DELETE CASCADE, import_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,import_id));
CREATE TABLE IF NOT EXISTS customer_audit (id text PRIMARY KEY, subject_hash text NOT NULL, event text NOT NULL, evidence jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS customer_deletions (user_id text PRIMARY KEY, status text NOT NULL CHECK(status IN ('PENDING_PROVIDER','COMPLETED')), requested_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz);
CREATE TABLE IF NOT EXISTS customer_mail (id text PRIMARY KEY, encrypted_payload text NOT NULL, recipient_hash text NOT NULL, attempts integer NOT NULL DEFAULT 0, next_attempt timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE customer_schema ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE customer_schema FROM PUBLIC;
ALTER TABLE customer_user ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE customer_user FROM PUBLIC;
ALTER TABLE customer_account ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE customer_account FROM PUBLIC;
ALTER TABLE customer_session ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE customer_session FROM PUBLIC;
ALTER TABLE customer_verification ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE customer_verification FROM PUBLIC;
ALTER TABLE customer_rate_limit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE customer_rate_limit FROM PUBLIC;
ALTER TABLE customer_data ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE customer_data FROM PUBLIC;
ALTER TABLE customer_order_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE customer_order_links FROM PUBLIC;
ALTER TABLE customer_imports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE customer_imports FROM PUBLIC;
ALTER TABLE customer_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE customer_audit FROM PUBLIC;
ALTER TABLE customer_deletions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE customer_deletions FROM PUBLIC;
ALTER TABLE customer_mail ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE customer_mail FROM PUBLIC;
INSERT INTO customer_schema(id,version) VALUES(1,1) ON CONFLICT(id) DO NOTHING;
`;
export async function migrateCustomerData(db: CustomerDB) {
  await sql.raw(customerSchemaSQL).execute(db);
}

/** The verified session subject applies only inside this transaction, including on pooled connections. */
export function withCustomerScope<T>(db: CustomerDB, subject: string, run: (tx: CustomerDB) => Promise<T>) {
  return db.transaction().execute(async tx => {
    await sql`select set_config('bolt.customer_id', ${subject}, true)`.execute(tx);
    return run(tx);
  });
}

/** The SQL uniqueness constraint serializes a claim against existing and competing account links. */
export function acquireOrderLink(db: CustomerDB, owner: string, orderId: string, publish: () => void) {
  return withCustomerScope(db, owner, async tx => {
    await tx.insertInto("customer_order_links")
      .values({order_id:orderId, user_id:owner, evidence:"guest-capability"})
      .onConflict(oc => oc.column("order_id").doNothing()).execute();
    const owned = await tx.selectFrom("customer_order_links").select("order_id")
      .where("order_id", "=", orderId).where("user_id", "=", owner).executeTakeFirst();
    if (!owned) return false;
    // Fulfillment is authoritative once this synchronous owner/revocation write returns.
    // On a subsequent SQL failure the verified owner can retry to restore this index row.
    publish();
    return true;
  });
}

/** Read historical links under their original account policy before activating guest exchange. */
export async function readHistoricalOrderLinks(db: CustomerDB) {
  const links: {order_id:string; user_id:string}[] = [];
  let cursor = "";
  for (;;) {
    const accounts = await db.selectFrom("customer_user").select("id").where("id",">",cursor).orderBy("id").limit(250).execute();
    for (const {id} of accounts) {
      const rows = await withCustomerScope(db,id,tx=>tx.selectFrom("customer_order_links")
        .select(["order_id","user_id"]).where("user_id","=",id).execute());
      links.push(...rows);
    }
    if (accounts.length < 250) break;
    cursor = accounts.at(-1)!.id;
  }
  return links;
}
