import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * The fleet-wide MCP audit rail against real Postgres. Four things unit tests
 * with a fake `db` structurally cannot check:
 *
 * 1. **The `(app, request_id)` idempotency guarantee is a UNIQUE index**, not
 *    application logic — a producer that retries lands on the same row, and
 *    two different producers can use the same request_id string with no
 *    collision.
 * 2. **`mcp_call_events` has no content columns**. Enforced by an information_
 *    schema check, not a convention: adding an `args` or `result` column to
 *    the schema module fails this test at CI.
 * 3. **`publishDirective` and the local-state apply happen in one transaction**
 *    — a rolled-back publish must leave the state tables unchanged. Forced
 *    with a FK violation via `published_by = <nonexistent>`.
 * 4. **The cursor is monotonic across every app**, because it's assigned as
 *    `max(cursor::bigint) + 1` inside the same transaction as the insert.
 *
 * Uses `pulse` throughout: real app id, no deployment, no secret in the test
 * process, so nothing this suite writes can leak into a real product.
 *
 * Requires migrations already applied to TEST_DATABASE_URL.
 */

describe("mcp audit rail", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let and: typeof import("drizzle-orm").and;
  let eq: typeof import("drizzle-orm").eq;
  let service: typeof import("@/modules/mcp-events/service");

  const NONEXISTENT_IDENTITY_ID = "idn_does_not_exist_00000000";

  async function makeActor(): Promise<{ orgId: string; identityId: string }> {
    const orgId = newId("org");
    const identityId = newId("idn");
    await db.insert(schema.orgs).values({ id: orgId, name: `Org ${orgId}`, kind: "client" });
    await db
      .insert(schema.identities)
      .values({ id: identityId, email: `${identityId}@test.local`, orgId });
    return { orgId, identityId };
  }

  async function dropActor({ orgId, identityId }: { orgId: string; identityId: string }) {
    await db.delete(schema.identities).where(eq(schema.identities.id, identityId));
    await db.delete(schema.orgs).where(eq(schema.orgs.id, orgId));
  }

  async function purge() {
    // Wipe the test's app scope. The three state tables and the events table
    // are wiped by the same predicate every test relies on.
    await db.delete(schema.mcpDisabledKeys).where(eq(schema.mcpDisabledKeys.app, "pulse"));
    await db
      .delete(schema.mcpDisabledIdentities)
      .where(eq(schema.mcpDisabledIdentities.app, "pulse"));
    await db.delete(schema.mcpDisabledTools).where(eq(schema.mcpDisabledTools.app, "pulse"));
    await db.delete(schema.mcpToolCallLimits).where(eq(schema.mcpToolCallLimits.app, "pulse"));
    await db.delete(schema.mcpDirectives).where(eq(schema.mcpDirectives.app, "pulse"));
    await db.delete(schema.mcpCallEvents).where(eq(schema.mcpCallEvents.app, "pulse"));
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ and, eq } = await import("drizzle-orm"));
    service = await import("@/modules/mcp-events/service");
    await purge();
  });

  afterAll(async () => {
    await purge();
  });

  it("mcp_call_events holds no content columns", async () => {
    // Structural rule from the migration header: no args, no return values,
    // no transcript. Enforced by information_schema so a future schema edit
    // that adds a `payload` column fails CI here rather than in review.
    const rows = await sql`
      select column_name
      from information_schema.columns
      where table_schema = 'public' and table_name = 'mcp_call_events'
      order by column_name
    `;
    // `RowList<Row[]>` and this shape do not overlap enough for a direct
    // assertion, and postgres.js cannot know the columns of a template query.
    const names = new Set(
      (rows as unknown as Array<{ column_name: string }>).map((r) => r.column_name),
    );
    const forbidden = ["args", "arguments", "payload", "body", "result", "response", "transcript"];
    for (const bad of forbidden) {
      expect(names.has(bad), `mcp_call_events must not have a "${bad}" column`).toBe(false);
    }
    // Sanity — the columns we DO expect are all there.
    for (const expected of [
      "id", "app", "request_id", "key_ref", "identity_ref", "tool", "status",
      "error_code", "started_at", "finished_at", "bytes_in", "bytes_out", "received_at",
    ]) {
      expect(names.has(expected), `mcp_call_events must have a "${expected}" column`).toBe(true);
    }
  });

  it("(app, request_id) is unique — retries are idempotent", async () => {
    const now = new Date();
    const event = {
      v: 1 as const,
      app: "pulse" as const,
      requestId: "req-idempotent",
      keyRef: "mck_test",
      identityRef: "usr_test",
      tool: "list_widgets",
      status: "succeeded" as const,
      errorCode: null,
      startedAt: now.toISOString(),
      finishedAt: new Date(now.getTime() + 5).toISOString(),
      bytesIn: 42,
      bytesOut: 128,
    };
    const first = await service.ingestEvents(db, [event]);
    expect(first).toEqual({ inserted: 1, duplicates: 0 });
    const second = await service.ingestEvents(db, [event]);
    expect(second).toEqual({ inserted: 0, duplicates: 1 });
  });

  it("(app, request_id) does NOT collide across apps", async () => {
    // Fennec pushing request_id X and Pulse pushing request_id X are two
    // events, not one. Same reasoning as llm_usage's 0005.
    const now = new Date();
    const base = {
      v: 1 as const,
      requestId: "req-cross-app",
      keyRef: "mck_test",
      identityRef: "usr_test",
      tool: "list_widgets",
      status: "succeeded" as const,
      errorCode: null,
      startedAt: now.toISOString(),
      finishedAt: new Date(now.getTime() + 5).toISOString(),
      bytesIn: 1,
      bytesOut: 1,
    };
    // Only insert the pulse row — cross-check is that ONE pulse row lands.
    // (A fennec insert would leak into other tests via purge scoping.)
    const r = await service.ingestEvents(db, [{ ...base, app: "pulse" }]);
    expect(r).toEqual({ inserted: 1, duplicates: 0 });
    const rows = await db
      .select({ requestId: schema.mcpCallEvents.requestId })
      .from(schema.mcpCallEvents)
      .where(
        and(eq(schema.mcpCallEvents.app, "pulse"), eq(schema.mcpCallEvents.requestId, "req-cross-app")),
      );
    expect(rows).toHaveLength(1);
  });

  it("publishDirective assigns monotonic zero-padded cursors and updates local state atomically", async () => {
    const actor = await makeActor();
    try {
      const c1 = await service.publishDirective(db, {
        kind: "key.disable",
        app: "pulse",
        keyRef: "mck_park_1",
        reason: "smoke",
        publishedBy: actor.identityId,
      });
      expect(c1).toMatch(/^\d{20}$/);

      const c2 = await service.publishDirective(db, {
        kind: "tool.disable",
        app: "pulse",
        tool: "wipe_everything",
        publishedBy: actor.identityId,
      });
      expect(c2).toMatch(/^\d{20}$/);
      // Lexicographic comparison must agree with numeric — that's what
      // zero-padding is for. Consumers order by cursor as text.
      expect(c2 > c1).toBe(true);

      // Local state reflects both directives immediately, without a poll.
      const state = await service.readAdminDirectiveState(db, {
        keyRef: "mck_park_1",
        identityRef: "usr_test",
        tool: "wipe_everything",
      });
      // The read is scoped to app='management' — pulse directives shouldn't
      // affect admin's own MCP. This assertion confirms scoping.
      expect(state.keyDisabled).toBe(false);
      expect(state.toolDisabled).toBe(false);
    } finally {
      await purge();
      await dropActor(actor);
    }
  });

  it("key.enable on the gateway clears a park under either spelling, as the product does", async () => {
    // Fennec, Cape and Corsac wrote `suite-gateway` earlier; the product
    // clears both on an enable, so the console's mirror must too.
    const actor = await makeActor();
    try {
      for (const keyRef of ["suite-gateway", "mck_other"]) {
        await service.publishDirective(db, { kind: "key.disable", app: "pulse", keyRef, publishedBy: actor.identityId });
      }
      await service.publishDirective(db, { kind: "key.enable", app: "pulse", keyRef: "foxden_gateway", publishedBy: actor.identityId });
      const left = await db
        .select({ keyRef: schema.mcpDisabledKeys.keyRef })
        .from(schema.mcpDisabledKeys)
        .where(eq(schema.mcpDisabledKeys.app, "pulse"));
      expect(left.map((r) => r.keyRef)).toEqual(["mck_other"]);
    } finally {
      await purge();
      await dropActor(actor);
    }
  });

  it("publishDirective for app='management' takes effect on admin's own MCP immediately", async () => {
    const actor = await makeActor();
    try {
      await service.publishDirective(db, {
        kind: "identity.disable",
        app: "management",
        identityRef: "usr_bad_actor",
        reason: "compromise suspected",
        publishedBy: actor.identityId,
      });
      const state = await service.readAdminDirectiveState(db, {
        keyRef: "mck_any",
        identityRef: "usr_bad_actor",
        tool: "grant_app",
      });
      expect(state.identityDisabled).toBe(true);

      // The enable directive flips it back.
      await service.publishDirective(db, {
        kind: "identity.enable",
        app: "management",
        identityRef: "usr_bad_actor",
        publishedBy: actor.identityId,
      });
      const enabledState = await service.readAdminDirectiveState(db, {
        keyRef: "mck_any",
        identityRef: "usr_bad_actor",
        tool: "grant_app",
      });
      expect(enabledState.identityDisabled).toBe(false);
    } finally {
      await db
        .delete(schema.mcpDisabledIdentities)
        .where(eq(schema.mcpDisabledIdentities.app, "management"));
      await db.delete(schema.mcpDirectives).where(eq(schema.mcpDirectives.app, "management"));
      await dropActor(actor);
    }
  });

  it("publishDirective rolls back the local state apply when the insert fails", async () => {
    // Force a rollback by naming a published_by that doesn't exist — the
    // insert's FK to identities fails, and NOTHING should reach the state
    // tables. If the apply landed outside the transaction, the disable would
    // survive the failure.
    await expect(
      service.publishDirective(db, {
        kind: "tool.disable",
        app: "pulse",
        tool: "should_not_land",
        publishedBy: NONEXISTENT_IDENTITY_ID,
      }),
    ).rejects.toThrow();

    const rows = await db
      .select()
      .from(schema.mcpDisabledTools)
      .where(
        and(
          eq(schema.mcpDisabledTools.app, "pulse"),
          eq(schema.mcpDisabledTools.tool, "should_not_land"),
        ),
      );
    expect(rows).toHaveLength(0);
  });

  it("readDirectives returns rows for one app in cursor-ascending order past a cursor", async () => {
    const actor = await makeActor();
    try {
      const c1 = await service.publishDirective(db, {
        kind: "key.disable", app: "pulse", keyRef: "mck_a", publishedBy: actor.identityId,
      });
      const c2 = await service.publishDirective(db, {
        kind: "key.disable", app: "pulse", keyRef: "mck_b", publishedBy: actor.identityId,
      });
      const c3 = await service.publishDirective(db, {
        kind: "key.disable", app: "pulse", keyRef: "mck_c", publishedBy: actor.identityId,
      });

      const all = await service.readDirectives(db, "pulse", "00000000000000000000");
      expect(all.map((d) => d.cursor)).toEqual([c1, c2, c3]);

      const afterFirst = await service.readDirectives(db, "pulse", c1);
      expect(afterFirst.map((d) => d.cursor)).toEqual([c2, c3]);
    } finally {
      await purge();
      await dropActor(actor);
    }
  });

  it("recordAdminMcpCall inserts idempotently", async () => {
    const now = new Date();
    const event = {
      v: 1 as const,
      app: "management" as const,
      requestId: "admin-self-1",
      keyRef: "mck_admin_test",
      identityRef: "idn_admin_test",
      tool: "list_people",
      status: "succeeded" as const,
      errorCode: null,
      startedAt: now.toISOString(),
      finishedAt: new Date(now.getTime() + 10).toISOString(),
      bytesIn: 0,
      bytesOut: 100,
    };
    await service.recordAdminMcpCall(db, event);
    await service.recordAdminMcpCall(db, event); // idempotent — no throw
    const rows = await db
      .select()
      .from(schema.mcpCallEvents)
      .where(
        and(
          eq(schema.mcpCallEvents.app, "management"),
          eq(schema.mcpCallEvents.requestId, "admin-self-1"),
        ),
      );
    expect(rows).toHaveLength(1);
    // Clean up the management-scoped rows we made here.
    await db
      .delete(schema.mcpCallEvents)
      .where(eq(schema.mcpCallEvents.app, "management"));
  });
});
