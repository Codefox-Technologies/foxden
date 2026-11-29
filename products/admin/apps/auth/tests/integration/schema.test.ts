import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APP_IDS, REVOCATION_REASONS } from "@codefox/shared/contracts/events.ts";
import { newId } from "@/common/ids";

/**
 * The invariants in this file are enforced by the DATABASE, and these tests
 * prove it by trying to violate them through a normal INSERT.
 *
 * That distinction is the whole point. Every one of these could have been a
 * check in a service function, and every one of those checks is one refactor
 * away from being skipped by a new code path — an importer, a seed script, a
 * console action written six weeks from now by someone who did not read this
 * file. A constraint cannot be forgotten.
 *
 * Requires migrations already applied to TEST_DATABASE_URL:
 *   DATABASE_URL=$TEST_DATABASE_URL node scripts/db-migrate.mjs
 */

/** Postgres SQLSTATEs, asserted by code rather than by message text. */
const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";
const NOT_NULL_VIOLATION = "23502";
const CHECK_VIOLATION = "23514";

interface DbFailure {
  code: string;
  constraint: string;
}

/**
 * Run a statement that must be rejected, and return the *driver's* error.
 *
 * Drizzle wraps driver errors in a `DrizzleQueryError` whose message is only
 * "Failed query: ...", so asserting on the message would pass for any failure
 * at all — including a typo in the test. Unwrapping to the postgres.js error
 * lets each test name the exact SQLSTATE and the exact constraint, which is
 * what makes these assertions about the schema instead of about the ORM.
 */
async function expectRejected(run: () => Promise<unknown>): Promise<DbFailure> {
  try {
    await run();
  } catch (thrown) {
    let error = thrown as { cause?: unknown; code?: string; constraint_name?: string };
    while (error && typeof error === "object" && error.cause) {
      error = error.cause as typeof error;
    }
    return { code: error?.code ?? "", constraint: error?.constraint_name ?? "" };
  }
  throw new Error("expected the database to reject this statement, but it succeeded");
}

describe("schema constraints are enforced by Postgres", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let dsql: typeof import("drizzle-orm").sql;

  const createdOrgIds: string[] = [];
  const createdIdentityIds: string[] = [];

  async function createOrg(overrides: { kind?: "home" | "client"; domain?: string } = {}) {
    const id = newId("org");
    createdOrgIds.push(id);
    await db.insert(schema.orgs).values({
      id,
      name: `Org ${id}`,
      domain: overrides.domain ?? null,
      kind: overrides.kind ?? "client",
    });
    return id;
  }

  async function createIdentity(orgId: string) {
    const id = newId("idn");
    createdIdentityIds.push(id);
    await db.insert(schema.identities).values({
      id,
      email: `${id}@test.local`,
      name: "Schema Test Identity",
      orgId,
    });
    return id;
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq, sql: dsql } = await import("drizzle-orm"));
  });

  afterAll(async () => {
    // Cascades clear grants, events, links and app identities.
    for (const id of createdIdentityIds) {
      await db.delete(schema.identities).where(eq(schema.identities.id, id));
    }
    for (const id of createdOrgIds) {
      await db.delete(schema.orgs).where(eq(schema.orgs.id, id));
    }
    await sql.end();
  });

  describe("exactly one home org", () => {
    it("rejects a second kind='home' org (orgs_single_home)", async () => {
      const first = newId("org");
      const second = newId("org");
      createdOrgIds.push(first, second);

      await db.insert(schema.orgs).values({ id: first, name: "Codefox", kind: "home" });

      const failure = await expectRejected(() =>
        db.insert(schema.orgs).values({ id: second, name: "Impostor", kind: "home" }),
      );
      expect(failure.code).toBe(UNIQUE_VIOLATION);
      expect(failure.constraint).toBe("orgs_single_home");

      // ...and the second row really is absent, not merely un-returned.
      const rows = await db
        .select({ id: schema.orgs.id })
        .from(schema.orgs)
        .where(eq(schema.orgs.kind, "home"));
      expect(rows).toHaveLength(1);
      expect(rows[0]?.id).toBe(first);
    });

    it("allows any number of client orgs", async () => {
      await createOrg();
      await createOrg();
      const rows = await db
        .select({ id: schema.orgs.id })
        .from(schema.orgs)
        .where(eq(schema.orgs.kind, "client"));
      expect(rows.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe("at most one live grant per (identity, app)", () => {
    it("rejects a duplicate live grant (app_grants_live_uq)", async () => {
      const identityId = await createIdentity(await createOrg());

      await db
        .insert(schema.appGrants)
        .values({ id: newId("grt"), identityId, app: "recall", role: "member" });

      const failure = await expectRejected(() =>
        db
          .insert(schema.appGrants)
          .values({ id: newId("grt"), identityId, app: "recall", role: "admin" }),
      );
      expect(failure.code).toBe(UNIQUE_VIOLATION);
      expect(failure.constraint).toBe("app_grants_live_uq");

      // The second, higher-privilege role did not land.
      const rows = await db
        .select({ role: schema.appGrants.role })
        .from(schema.appGrants)
        .where(eq(schema.appGrants.identityId, identityId));
      expect(rows.map((r) => r.role)).toEqual(["member"]);
    });

    it("allows re-granting after revocation, and keeps the revoked row", async () => {
      const identityId = await createIdentity(await createOrg());
      const firstGrant = newId("grt");

      await db
        .insert(schema.appGrants)
        .values({ id: firstGrant, identityId, app: "fennec", role: "admin" });
      await db
        .update(schema.appGrants)
        .set({ revokedAt: new Date() })
        .where(eq(schema.appGrants.id, firstGrant));

      // The partial index only covers live rows, so this must succeed.
      await db
        .insert(schema.appGrants)
        .values({ id: newId("grt"), identityId, app: "fennec", role: "member" });

      const rows = await db
        .select({ role: schema.appGrants.role })
        .from(schema.appGrants)
        .where(eq(schema.appGrants.identityId, identityId));
      // History survived: revocation is a timestamp, never a DELETE.
      expect(rows.map((r) => r.role).sort()).toEqual(["admin", "member"]);
    });

    it("keeps the same app grantable to a different identity", async () => {
      const orgId = await createOrg();
      const a = await createIdentity(orgId);
      const b = await createIdentity(orgId);
      await db
        .insert(schema.appGrants)
        .values({ id: newId("grt"), identityId: a, app: "pulse", role: "member" });
      await db
        .insert(schema.appGrants)
        .values({ id: newId("grt"), identityId: b, app: "pulse", role: "member" });
      const rows = await db.select({ id: schema.appGrants.id }).from(schema.appGrants);
      expect(rows.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe("app identity mapping is one-to-one in both directions", () => {
    it("rejects two identities claiming one product account (app_identities_app_external_uq)", async () => {
      const orgId = await createOrg();
      const a = await createIdentity(orgId);
      const b = await createIdentity(orgId);
      const externalUserId = `usr_${newId("x")}`;

      await db
        .insert(schema.appIdentities)
        .values({ id: newId("api"), identityId: a, app: "fennec", externalUserId });

      const failure = await expectRejected(() =>
        db
          .insert(schema.appIdentities)
          .values({ id: newId("api"), identityId: b, app: "fennec", externalUserId }),
      );
      expect(failure.code).toBe(UNIQUE_VIOLATION);
      expect(failure.constraint).toBe("app_identities_app_external_uq");
    });

    it("rejects one identity holding two accounts in one product (app_identities_identity_app_uq)", async () => {
      const identityId = await createIdentity(await createOrg());

      await db.insert(schema.appIdentities).values({
        id: newId("api"),
        identityId,
        app: "recall",
        externalUserId: `usr_${newId("x")}`,
      });

      const failure = await expectRejected(() =>
        db.insert(schema.appIdentities).values({
          id: newId("api"),
          identityId,
          app: "recall",
          externalUserId: `usr_${newId("x")}`,
        }),
      );
      expect(failure.code).toBe(UNIQUE_VIOLATION);
      expect(failure.constraint).toBe("app_identities_identity_app_uq");
    });
  });

  describe("sso links are keyed on the provider subject, not the email", () => {
    it("rejects a second identity claiming one (provider, subject)", async () => {
      const orgId = await createOrg();
      const a = await createIdentity(orgId);
      const b = await createIdentity(orgId);
      const subject = `sub-${newId("s")}`;

      await db
        .insert(schema.ssoLinks)
        .values({ id: newId("sso"), identityId: a, provider: "google", subject });

      const failure = await expectRejected(() =>
        db
          .insert(schema.ssoLinks)
          .values({ id: newId("sso"), identityId: b, provider: "google", subject }),
      );
      expect(failure.code).toBe(UNIQUE_VIOLATION);
      expect(failure.constraint).toBe("sso_links_provider_subject_uq");
    });

    it("keeps the same subject usable under a different provider", async () => {
      const identityId = await createIdentity(await createOrg());
      const subject = `sub-${newId("s")}`;
      await db
        .insert(schema.ssoLinks)
        .values({ id: newId("sso"), identityId, provider: "google", subject });
      await db
        .insert(schema.ssoLinks)
        .values({ id: newId("sso"), identityId, provider: "entra", subject });
      const rows = await db
        .select({ id: schema.ssoLinks.id })
        .from(schema.ssoLinks)
        .where(eq(schema.ssoLinks.identityId, identityId));
      expect(rows).toHaveLength(2);
    });
  });

  describe("the access-change feed", () => {
    it("hands out a strictly increasing cursor across grants and revocations alike", async () => {
      const identityId = await createIdentity(await createOrg());
      const externalUserId = `usr_${newId("x")}`;

      await db.insert(schema.accessEvents).values({
        id: newId("evt"),
        kind: "granted",
        identityId,
        app: "recall",
        externalUserId,
      });
      await db.insert(schema.accessEvents).values({
        id: newId("evt"),
        kind: "revoked",
        identityId,
        app: "recall",
        externalUserId,
        reason: "grant_revoked",
      });

      const rows = await db
        .select({ cursor: schema.accessEvents.cursor, kind: schema.accessEvents.kind })
        .from(schema.accessEvents)
        .where(eq(schema.accessEvents.identityId, identityId));
      expect(rows).toHaveLength(2);
      const granted = rows.find((r) => r.kind === "granted");
      const revoked = rows.find((r) => r.kind === "revoked");
      // One sequence, so "which happened last" is a database fact. Two tables
      // could not answer this.
      expect(BigInt(revoked?.cursor ?? 0n)).toBeGreaterThan(BigInt(granted?.cursor ?? 0n));
    });

    it("rejects a revocation with no reason (access_events_reason_ck)", async () => {
      const identityId = await createIdentity(await createOrg());
      const failure = await expectRejected(() =>
        db.insert(schema.accessEvents).values({
          id: newId("evt"),
          kind: "revoked",
          identityId,
          app: "recall",
          externalUserId: `usr_${newId("x")}`,
        }),
      );
      expect(failure.code).toBe(CHECK_VIOLATION);
      expect(failure.constraint).toBe("access_events_reason_ck");
    });

    it("rejects a grant that carries a revocation reason", async () => {
      const identityId = await createIdentity(await createOrg());
      const failure = await expectRejected(() =>
        db.insert(schema.accessEvents).values({
          id: newId("evt"),
          kind: "granted",
          identityId,
          app: "recall",
          externalUserId: `usr_${newId("x")}`,
          reason: "grant_revoked",
        }),
      );
      expect(failure.code).toBe(CHECK_VIOLATION);
      expect(failure.constraint).toBe("access_events_reason_ck");
    });
  });

  describe("the database types match the shared contract", () => {
    it("app_id is exactly APP_IDS", async () => {
      const rows = await db.execute<{ label: string }>(
        dsql`SELECT e.enumlabel AS label FROM pg_enum e
             JOIN pg_type t ON t.oid = e.enumtypid
             WHERE t.typname = 'app_id' ORDER BY e.enumsortorder`,
      );
      expect([...rows].map((r) => r.label)).toEqual([...APP_IDS]);
    });

    it("revocation_reason is exactly REVOCATION_REASONS", async () => {
      const rows = await db.execute<{ label: string }>(
        dsql`SELECT e.enumlabel AS label FROM pg_enum e
             JOIN pg_type t ON t.oid = e.enumtypid
             WHERE t.typname = 'revocation_reason' ORDER BY e.enumsortorder`,
      );
      expect([...rows].map((r) => r.label)).toEqual([...REVOCATION_REASONS]);
    });
  });

  describe("llm_usage carries no content column (LLM gateway plan, A2)", () => {
    // The whole point of centralizing every product's LLM traffic through one
    // service is that this service's Postgres must NOT become the estate's
    // single highest-value content target. That has to be a schema fact, not
    // a habit some later migration breaks — hence enumerating the live
    // columns rather than trusting the model file.
    it("has no text/content-shaped column beyond the known code/id fields", async () => {
      const rows = await db.execute<{ column_name: string; data_type: string }>(
        dsql`SELECT column_name, data_type FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'llm_usage'`,
      );
      const columns = [...rows].map((r) => r.column_name);

      // Every column this migration is allowed to have. Anything else present
      // means a later change added a field this table was designed to never
      // hold — most dangerously a prompt/completion/transcript column.
      const allowed = new Set([
        "id",
        "app",
        "org_id",
        "identity_id",
        "attribution",
        "tier",
        "model",
        "input_tokens",
        "output_tokens",
        "cache_write_tokens",
        "cache_read_tokens",
        "cost_micro_usd",
        "input_rate_micro_usd_per_mtok",
        "output_rate_micro_usd_per_mtok",
        "cache_write_rate_micro_usd_per_mtok",
        "cache_read_rate_micro_usd_per_mtok",
        // A transcription's billed audio length and per-hour rate (0029): numbers, never the audio or its words.
        "audio_ms",
        "audio_rate_micro_usd_per_hour",
        // A speech request's billed characters and per-million-character rate (0030): numbers, never the text.
        "speech_chars",
        "speech_rate_micro_usd_per_million_chars",
        "status",
        "error_code",
        "request_id",
        "started_at",
        "finished_at",
      ]);
      for (const column of columns) {
        expect(allowed.has(column)).toBe(true);
      }

      // Name the specific attack this guards: no column named like a place a
      // prompt or completion could be stashed.
      const forbiddenNamePattern = /prompt|completion|transcript|content|message|text|body/i;
      const suspicious = columns.filter(
        (c) => forbiddenNamePattern.test(c) && c !== "error_code",
      );
      expect(suspicious).toEqual([]);
    });

    it("enforces (app, tier) uniqueness on llm_routing_policy", async () => {
      const failure = await expectRejected(async () => {
        await db.insert(schema.llmRoutingPolicy).values({
          id: newId("lrp"),
          app: "recall",
          tier: "fast",
          model: "claude-haiku-4-5",
          maxOutputTokens: 512,
        });
        await db.insert(schema.llmRoutingPolicy).values({
          id: newId("lrp"),
          app: "recall",
          tier: "fast",
          model: "claude-sonnet-5",
          maxOutputTokens: 1024,
        });
      });
      expect(failure.code).toBe(UNIQUE_VIOLATION);
      expect(failure.constraint).toBe("llm_routing_policy_app_tier_uq");
      await db
        .delete(schema.llmRoutingPolicy)
        .where(eq(schema.llmRoutingPolicy.app, "recall"));
    });
  });

  describe("an identity belongs to exactly one org", () => {
    it("refuses an identity with no org", async () => {
      const failure = await expectRejected(
        () =>
          sql`INSERT INTO identities (id, email, org_id)
              VALUES (${newId("idn")}, ${`${newId("idn")}@test.local`}, NULL)`,
      );
      expect(failure.code).toBe(NOT_NULL_VIOLATION);
    });

    it("refuses an identity pointing at an org that does not exist", async () => {
      const failure = await expectRejected(() => createIdentity("org_does_not_exist"));
      expect(failure.code).toBe(FOREIGN_KEY_VIOLATION);
      // Postgres' own default name for an inline REFERENCES. The migration SQL
      // is what creates this schema, not Drizzle, so the DB's naming wins over
      // Drizzle's `<table>_<col>_<ref>_fk` convention.
      expect(failure.constraint).toBe("identities_org_id_fkey");
    });
  });

  describe("directory sync (0024)", () => {
    async function createConnection(orgId: string, extra: Record<string, unknown> = {}) {
      const id = newId("dir");
      await db.insert(schema.directoryConnections).values({ id, orgId, provider: "entra", tenantId: "t", ...extra });
      return id;
    }

    it("allows one live connection per (org, provider), and a reconnect after a disconnect", async () => {
      const orgId = await createOrg();
      const first = await createConnection(orgId);
      const failure = await expectRejected(() => createConnection(orgId));
      expect(failure.code).toBe(UNIQUE_VIOLATION);
      expect(failure.constraint).toBe("directory_connections_live_uq");

      await db
        .update(schema.directoryConnections)
        .set({ disconnectedAt: new Date() })
        .where(eq(schema.directoryConnections.id, first));
      await createConnection(orgId);
      await db.delete(schema.directoryConnections).where(eq(schema.directoryConnections.orgId, orgId));
    });

    it("keeps the credential and its key version null together", async () => {
      const orgId = await createOrg();
      const failure = await expectRejected(() => createConnection(orgId, { credentialEncrypted: "sealed" }));
      expect(failure.code).toBe(CHECK_VIOLATION);
      expect(failure.constraint).toBe("directory_connections_credential_ck");
    });

    it("one rule per (connection, group, app); a deleted rule leaves its grants, unmarked", async () => {
      const orgId = await createOrg();
      const connectionId = await createConnection(orgId);
      const rule = { connectionId, groupExternalId: "*", groupName: "Everyone", app: "recall" as const, role: "member", position: 1 };
      const ruleId = newId("drl");
      await db.insert(schema.directoryRules).values({ id: ruleId, ...rule });
      const failure = await expectRejected(() =>
        db.insert(schema.directoryRules).values({ id: newId("drl"), ...rule, role: "admin", position: 2 }),
      );
      expect(failure.code).toBe(UNIQUE_VIOLATION);
      expect(failure.constraint).toBe("directory_rules_group_app_uq");

      const identityId = await createIdentity(orgId);
      const [person] = await db.select().from(schema.identities).where(eq(schema.identities.id, identityId));
      expect(person?.suspendedByDirectory).toBe(false);

      const grantId = newId("grt");
      await db.insert(schema.appGrants).values({ id: grantId, identityId, app: "recall", role: "member", directoryRuleId: ruleId });
      await db.delete(schema.directoryRules).where(eq(schema.directoryRules.id, ruleId));
      const [grant] = await db.select().from(schema.appGrants).where(eq(schema.appGrants.id, grantId));
      expect(grant?.directoryRuleId).toBeNull();
      expect(grant?.revokedAt).toBeNull();
      await db.delete(schema.directoryConnections).where(eq(schema.directoryConnections.orgId, orgId));
    });
  });
});
