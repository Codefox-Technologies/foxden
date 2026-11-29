import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The estate client registry seeds itself, idempotently — the property the
 * "works out of the box on deploy" claim rests on. A fresh admin needs no SQL
 * step to register `pampas`; the first authorize request does it, and a second
 * call changes nothing.
 *
 * The redirect URI asserted here is the *exact* string Pampas' own
 * `codefoxAuthConfig()` builds (`<BASE_URL>/api/auth/codefox/callback`). If the
 * two ever drift, every Pampas login fails `redirect_uri_mismatch` — so this
 * pins them together across the two products.
 *
 * Requires migrations already applied to TEST_DATABASE_URL.
 */
/**
 * Every id `ESTATE_CLIENTS` seeds. Kept here so the cleanup below cannot fall
 * behind the registry and leak rows into the next run — the failure that made
 * the previous single-id delete a trap the moment a second client landed.
 */
const SEEDED = ["pampas", "corsac", "fennec", "recall", "pulse", "communications", "cape"] as const;

describe("estate oauth-client registration", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let inArray: typeof import("drizzle-orm").inArray;
  let ensureEstateClients: typeof import("@/modules/oidc/clients").ensureEstateClients;
  let findClient: typeof import("@/modules/oidc/clients").findClient;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq, inArray } = await import("drizzle-orm"));
    ({ ensureEstateClients, findClient } = await import("@/modules/oidc/clients"));
  });

  afterAll(async () => {
    await db
      .delete(schema.oauthClients)
      .where(inArray(schema.oauthClients.id, [...SEEDED, "no_such_app"]));
    await sql.end();
  });

  it("registers the pampas client with the exact redirect URI pampas sends", async () => {
    await ensureEstateClients(db);
    const client = await findClient(db, "pampas");
    expect(client).not.toBeNull();
    expect(client?.app).toBe("pampas");
    expect(client?.redirectUris).toEqual(["https://forms.codefox.ai/api/auth/codefox/callback"]);
  });

  it("is idempotent — a second call inserts nothing and does not throw", async () => {
    await ensureEstateClients(db);
    await ensureEstateClients(db);
    const rows = await db
      .select({ id: schema.oauthClients.id })
      .from(schema.oauthClients)
      .where(eq(schema.oauthClients.id, "pampas"));
    expect(rows).toHaveLength(1);
  });

  /**
   * The products registered ahead of their cutover. Each redirect URI is
   * the exact string that product's own client leg will build — the runbook's
   * hostname plus the estate's `/api/auth/codefox/callback` convention. A
   * mismatch here is a `redirect_uri_mismatch` on every login of that product,
   * which is why the strings are pinned rather than pattern-matched.
   */
  it.each([
    ["corsac", "https://sign.codefox.ai/api/auth/codefox/callback"],
    ["fennec", "https://crm.codefox.ai/api/auth/codefox/callback"],
    ["recall", "https://meet.codefox.ai/api/auth/codefox/callback"],
    ["pulse", "https://pulse.codefox.ai/api/auth/codefox/callback"],
    ["communications", "https://agent.codefox.ai/api/auth/codefox/callback"],
    ["cape", "https://calls.codefox.ai/api/auth/codefox/callback"],
  ])("registers %s with the exact redirect URI it will send", async (id, uri) => {
    await ensureEstateClients(db);
    const client = await findClient(db, id);
    expect(client?.app).toBe(id);
    expect(client?.redirectUris).toEqual([uri]);
  });

  it("returns null for an unregistered client id (→ unknown_client)", async () => {
    expect(await findClient(db, "no_such_app")).toBeNull();
  });
});
