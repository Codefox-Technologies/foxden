import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { changeRegisteredClient, parseArgs } from "../../scripts/provision-oauth-client.mjs";

/**
 * A server that moves to a new domain: `foxden domain set` gave every product its new address and
 * left Admin's client registry on the old one, so every sign-in answered `redirect_uri_mismatch`. The registry is
 * insert-if-absent on purpose, so the move now runs `scripts/provision-oauth-client.mjs --if-registered` for each
 * product, in Admin's own container. This is that script's part against a real database, as the login the app
 * container holds (`admin_app` in CI): the real SQL, the audit row, and the check `/api/authorize` makes.
 *
 * Requires migrations already applied to TEST_DATABASE_URL.
 */
const ID = "move-test-client";
const OLD = "https://crm.old.example/api/auth/codefox/callback";
const NEW = "https://crm.new.example/api/auth/codefox/callback";

describe("provision-oauth-client: a client that is already registered", () => {
  let sql: postgres.Sql;
  let findClient: typeof import("@/modules/oidc/clients").findClient;
  let isRegisteredRedirectUri: typeof import("@/modules/oidc/validation").isRegisteredRedirectUri;
  let db: typeof import("@/db/client").db;
  let appSql: typeof import("@/db/client").sql;

  const audits = () => sql`SELECT actor_identity_id, action, entity_type, before, after FROM audit_log WHERE entity_id = ${ID} ORDER BY created_at`;
  const clear = async () => {
    await sql`DELETE FROM audit_log WHERE entity_id = ${ID}`;
    await sql`DELETE FROM oauth_clients WHERE id = ${ID}`;
  };

  beforeAll(async () => {
    sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
    ({ findClient } = await import("@/modules/oidc/clients"));
    ({ isRegisteredRedirectUri } = await import("@/modules/oidc/validation"));
    ({ db, sql: appSql } = await import("@/db/client"));
  });

  beforeEach(async () => {
    await clear();
    // The row `ensureEstateClients` leaves: one callback on the product's origin, an unused placeholder secret.
    await sql`
      INSERT INTO oauth_clients (id, app, name, redirect_uris, link_secret_encrypted, link_key_version)
      VALUES (${ID}, 'fennec', 'Fennec CRM', ARRAY[${OLD}], 'placeholder', 1)`;
  });

  afterAll(async () => {
    await clear();
    await sql.end();
    await appSql.end();
  });

  it("a move replaces the return address: the old host no longer receives a sign-in code, the new one does", async () => {
    const result = await changeRegisteredClient(sql, { id: ID, app: "fennec", redirectUris: [NEW], ifRegistered: true });
    expect(result).toEqual({ state: "updated", before: [OLD], redirectUris: [NEW], reenabled: false, disabled: false });

    // What `/api/authorize` reads and checks.
    const client = await findClient(db, ID);
    expect(client?.redirectUris).toEqual([NEW]);
    expect(isRegisteredRedirectUri(NEW, client!.redirectUris)).toBe(true);
    expect(isRegisteredRedirectUri(OLD, client!.redirectUris)).toBe(false);
  });

  it("the change is in the activity log, with what the list was and what it is, and no secret", async () => {
    await changeRegisteredClient(sql, { id: ID, app: "fennec", redirectUris: [NEW], ifRegistered: true });
    expect(await audits()).toEqual([
      {
        actor_identity_id: null,
        action: "oauth_client.redirect_uris_changed",
        entity_type: "oauth_client",
        before: { redirectUris: [OLD] },
        after: { redirectUris: [NEW] },
      },
    ]);
  });

  it("asked again with the same address: nothing is written, and no second log entry", async () => {
    await changeRegisteredClient(sql, { id: ID, app: "fennec", redirectUris: [NEW], ifRegistered: true });
    const again = await changeRegisteredClient(sql, { id: ID, app: "fennec", redirectUris: [NEW], ifRegistered: true });
    expect(again).toEqual({ state: "unchanged", redirectUris: [NEW], disabled: false });
    expect(await audits()).toHaveLength(1);
  });

  it("a move never switches a disabled client back on, and never renames one", async () => {
    await sql`UPDATE oauth_clients SET disabled_at = now() WHERE id = ${ID}`;
    const result = await changeRegisteredClient(sql, { id: ID, app: "fennec", name: "Renamed", redirectUris: [NEW], ifRegistered: true });
    expect(result).toMatchObject({ state: "updated", reenabled: false, disabled: true });
    const [row] = await sql`SELECT name, redirect_uris, disabled_at FROM oauth_clients WHERE id = ${ID}`;
    expect(row).toMatchObject({ name: "Fennec CRM", redirect_uris: [NEW] });
    expect(row!.disabled_at).not.toBeNull();
    // Disabled reads as absent at the front door, exactly as before the move.
    expect(await findClient(db, ID)).toBeNull();
  });

  it("the operator's own run (no --if-registered) still re-enables and renames, as it always has", async () => {
    await sql`UPDATE oauth_clients SET disabled_at = now() WHERE id = ${ID}`;
    const result = await changeRegisteredClient(sql, { id: ID, app: "fennec", name: "Fennec", redirectUris: [] });
    expect(result).toMatchObject({ state: "updated", reenabled: true, redirectUris: [OLD] });
    const [row] = await sql`SELECT name, redirect_uris, disabled_at FROM oauth_clients WHERE id = ${ID}`;
    expect(row).toEqual({ name: "Fennec", redirect_uris: [OLD], disabled_at: null });
    // The address list did not change, so there is nothing to log about it.
    expect(await audits()).toHaveLength(0);
  });

  it("a client with no row is left alone: the script reports it and writes nothing", async () => {
    await clear();
    expect(await changeRegisteredClient(sql, { id: ID, app: "fennec", redirectUris: [NEW], ifRegistered: true })).toEqual({ state: "absent" });
    expect(await sql`SELECT 1 FROM oauth_clients WHERE id = ${ID}`).toHaveLength(0);
    expect(await audits()).toHaveLength(0);
  });

  it("a client named under another app is refused, and its addresses stay as they were", async () => {
    await expect(changeRegisteredClient(sql, { id: ID, app: "corsac", redirectUris: [NEW], ifRegistered: true })).rejects.toThrow(
      "registered for the app fennec, not corsac",
    );
    const [row] = await sql`SELECT redirect_uris FROM oauth_clients WHERE id = ${ID}`;
    expect(row!.redirect_uris).toEqual([OLD]);
    expect(await audits()).toHaveLength(0);
  });

  it("several addresses are stored in the order given", async () => {
    const local = "http://localhost:3001/api/auth/codefox/callback";
    await changeRegisteredClient(sql, { id: ID, app: "fennec", redirectUris: [NEW, local] });
    const [row] = await sql`SELECT redirect_uris FROM oauth_clients WHERE id = ${ID}`;
    expect(row!.redirect_uris).toEqual([NEW, local]);
  });
});

describe("provision-oauth-client: its arguments, as `foxden domain set` passes them", () => {
  it("reads the installer's argv", () => {
    expect(parseArgs(["--id", "fennec", "--app", "fennec", "--redirect-uri", NEW, "--if-registered"])).toEqual({
      id: "fennec",
      app: "fennec",
      name: null,
      redirectUris: [NEW],
      ifRegistered: true,
      help: false,
    });
  });

  it("refuses a flag it does not know, and a flag with no value", () => {
    expect(() => parseArgs(["--id", "fennec", "--force"])).toThrow("unknown flag --force");
    expect(() => parseArgs(["--id", "--app", "fennec"])).toThrow("--id needs a value");
  });
});
