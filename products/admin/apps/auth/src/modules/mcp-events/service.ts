import "server-only";
import { and, desc, eq, getTableColumns, gt, inArray, sql } from "drizzle-orm";
import type { InferInsertModel, SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { mcpCallEvents, mcpDirectives } from "@/db/schema/mcp-events";
import {
  mcpDisabledIdentities,
  mcpDisabledKeys,
  mcpDisabledTools,
  mcpToolCallLimits,
} from "@/db/schema/mcp-local-state";
import { appIdentities, auditLog, identities } from "@/db/schema";
import { newId } from "@/common/ids";
import { cursorKey, keysetPage, type PageAt } from "@/lib/keyset";
import {
  MCP_DIRECTIVE_CURSOR_START,
  type AppId,
  type McpCallEvent,
  type McpDirective,
} from "@codefox/shared/contracts/mcp-events.ts";
import type { DirectiveState } from "@codefox/shared/contracts/mcp-events-client.ts";
import { keyRefSpellings } from "@codefox/shared/mcp/gateway-key.ts";

/**
 * The receiver + control-plane service for the fleet-wide MCP audit rail.
 *
 * Two halves live here because they read/write the same two tables and share
 * the same cursor arithmetic:
 *
 * - {@link ingestEvents} — the receiver. Idempotent by `(app, request_id)`
 *   via an `ON CONFLICT DO NOTHING` so a producer's retry lands on the same
 *   row, and a batch of 500 with two duplicates is 498 inserts, not a whole-
 *   batch failure.
 * - {@link publishDirective} + {@link readDirectives} — the control plane.
 *   Cursor assignment is a `SELECT max(cursor)` inside a transaction, then
 *   `+1` zero-padded to 20 digits. Same-tx read + write plus the unique
 *   `(app, cursor)` index means two concurrent publishes serialize rather
 *   than tie.
 *
 * The service holds no HMAC logic — that lives in the route handler
 * (`/api/mcp/events`, `/api/mcp/directives`) so a route handler test can
 * assert refusal shape without owning DB fixtures.
 */

type Db = NodePgDatabase<Record<string, unknown>>;

export interface IngestResult {
  /** Rows the receiver saw for the first time. */
  inserted: number;
  /** Rows already present with the same (app, request_id) — treated as an
   *  idempotent retry, not an error. */
  duplicates: number;
}

/**
 * Insert a batch. Every row goes through the same INSERT statement with
 * `ON CONFLICT (app, request_id) DO NOTHING`, so a mix of new and retried
 * events lands in one round-trip and reports a truthful `duplicates` count.
 */
export async function ingestEvents(
  db: Db,
  events: McpCallEvent[],
): Promise<IngestResult> {
  if (events.length === 0) return { inserted: 0, duplicates: 0 };

  const rows: InferInsertModel<typeof mcpCallEvents>[] = events.map((e) => ({
    id: newId("mce"),
    app: e.app,
    requestId: e.requestId,
    keyRef: e.keyRef,
    identityRef: e.identityRef,
    tool: e.tool,
    status: e.status,
    errorCode: e.errorCode,
    startedAt: new Date(e.startedAt),
    finishedAt: new Date(e.finishedAt),
    bytesIn: e.bytesIn,
    bytesOut: e.bytesOut,
  }));

  const inserted = await db
    .insert(mcpCallEvents)
    .values(rows)
    .onConflictDoNothing({ target: [mcpCallEvents.app, mcpCallEvents.requestId] })
    .returning({ id: mcpCallEvents.id });

  return {
    inserted: inserted.length,
    duplicates: rows.length - inserted.length,
  };
}

export interface ActivityQuery {
  app?: AppId;
  identityRef?: string;
  tool?: string;
  status?: "succeeded" | "failed" | "refused";
}

/**
 * One page of `/mcp/activity`, newest first, under its filters (`lib/keyset.ts`). The page
 * is a position in the stream, never an offset, and it reads `mcp_call_events_started_idx` (migration 0044): the
 * table holds every call every assistant ever made, and sorting it whole for each page took a fifth of a second.
 */
export async function pageActivity(db: Db, q: ActivityQuery, at: PageAt) {
  const conditions: SQL[] = [];
  if (q.app) conditions.push(eq(mcpCallEvents.app, q.app));
  if (q.identityRef) conditions.push(eq(mcpCallEvents.identityRef, q.identityRef));
  if (q.tool) conditions.push(eq(mcpCallEvents.tool, q.tool));
  if (q.status) conditions.push(eq(mcpCallEvents.status, q.status));
  return keysetPage({ column: mcpCallEvents.startedAt, id: mcpCallEvents.id, at }, (window) =>
    db
      .select({ ...getTableColumns(mcpCallEvents), cursorKey: cursorKey(mcpCallEvents.startedAt) })
      .from(mcpCallEvents)
      .where(and(...conditions, window.where))
      .orderBy(...window.orderBy)
      .limit(window.limit));
}

/** Who an activity row's `identityRef` is, when this console knows them. */
export interface CallerIdentity {
  identityId: string;
  name: string | null;
  email: string;
  kind: "person" | "agent";
}

/**
 * Resolve each row's `identityRef` to the identity behind it, keyed
 * `${app}:${identityRef}`. A `management` row (this console, or the foxden
 * gateway) carries the `idn_` id itself; a product row carries the product's
 * own user id, found through `app_identities.external_user_id`. A ref nobody
 * is linked to is simply absent, and the page shows it raw.
 */
export async function resolveCallers(
  db: Db,
  rows: ReadonlyArray<{ app: string; identityRef: string }>,
): Promise<Map<string, CallerIdentity>> {
  const resolved = new Map<string, CallerIdentity>();
  const own = [...new Set(rows.filter((r) => r.app === "management").map((r) => r.identityRef))];
  const product = [...new Set(rows.filter((r) => r.app !== "management").map((r) => r.identityRef))];
  const fields = { identityId: identities.id, name: identities.name, email: identities.email, kind: identities.kind };

  if (own.length > 0) {
    for (const row of await db.select(fields).from(identities).where(inArray(identities.id, own))) {
      resolved.set(`management:${row.identityId}`, row);
    }
  }
  if (product.length > 0) {
    const linked = await db
      .select({ ...fields, app: appIdentities.app, externalUserId: appIdentities.externalUserId })
      .from(appIdentities)
      .innerJoin(identities, eq(appIdentities.identityId, identities.id))
      .where(inArray(appIdentities.externalUserId, product));
    for (const { app, externalUserId, ...caller } of linked) resolved.set(`${app}:${externalUserId}`, caller);
  }
  return resolved;
}

/**
 * Per-app + per-tool aggregate for the last N hours. Small enough to compute
 * on every page load without a materialized view; if this ever isn't, a
 * 30-second refresh cache on the page is the fix, not a summary table.
 */
/**
 * The gateway's rows in `mcp_call_events` (`recordAdminMcpCall`). A call through it is written twice, once here and
 * once by the product that ran it, with no id in common, so a total of calls counts this app's rows alone.
 */
export const GATEWAY_APP = "management" satisfies AppId;

export async function toolCallCounts(db: Db, sinceHours = 24) {
  return db
    .select({
      app: mcpCallEvents.app,
      tool: mcpCallEvents.tool,
      total: sql<number>`count(*)::int`,
      failed: sql<number>`count(*) filter (where status = 'failed')::int`,
      refused: sql<number>`count(*) filter (where status = 'refused')::int`,
    })
    .from(mcpCallEvents)
    .where(sql`${mcpCallEvents.startedAt} > now() - (${sinceHours}::int * interval '1 hour')`)
    .groupBy(mcpCallEvents.app, mcpCallEvents.tool)
    .orderBy(desc(sql`count(*)`));
}

/**
 * Publish one directive. Cursor is assigned inside the transaction as
 * `max(cursor) + 1` zero-padded — a `SELECT max` outside the transaction plus
 * two concurrent publishers would tie, and the unique `(app, cursor)` index
 * would reject one; folding that into a single transaction with an `INSERT
 * ... SELECT` serializes the max read against the insert.
 *
 * `publishedBy` is the acting admin's identity id; the actions layer resolves
 * it from the session before calling here.
 */
export interface PublishInput {
  kind: McpDirective["kind"];
  app: AppId;
  keyRef?: string;
  identityRef?: string;
  tool?: string;
  callsPerDay?: number | null;
  reason?: string;
  publishedBy: string;
}

export async function publishDirective(db: Db, input: PublishInput): Promise<string> {
  const id = newId("mcd");

  // The publish + the admin-local apply run in one transaction. Admin is BOTH
  // the control plane AND a producer (its own MCP server at POST /api/mcp),
  // and it does not poll itself — so the projected state for `app='management'`
  // has to be updated in-band with the insert. For every other app the local
  // apply is only advisory: producers still poll and reconcile the same
  // directive from `mcp_directives` on their next cycle, and their own
  // migration owns their state tables. This is deliberate double-writing: the
  // console gets a straight read of "here is what has been published, and
  // here is what is currently in force fleet-wide" from admin's own tables.
  return db.transaction(async (tx) => {
    const [row] = await tx.execute<{ cursor: string }>(sql`
      INSERT INTO mcp_directives (
        id, cursor, kind, app, key_ref, identity_ref, tool, calls_per_day, reason, published_by
      )
      SELECT
        ${id},
        lpad(((coalesce(max(cursor::bigint), 0) + 1)::text), 20, '0'),
        ${input.kind},
        ${input.app},
        ${input.keyRef ?? null},
        ${input.identityRef ?? null},
        ${input.tool ?? null},
        ${input.callsPerDay ?? null},
        ${input.reason ?? null},
        ${input.publishedBy}
      FROM mcp_directives
      RETURNING cursor
    `);

    if (!row) throw new Error("mcp_directives insert returned no row");

    await applyDirectiveToLocalState(tx as Db, {
      kind: input.kind,
      cursor: row.cursor,
      app: input.app,
      keyRef: input.keyRef,
      identityRef: input.identityRef,
      tool: input.tool,
      callsPerDay: input.callsPerDay,
      reason: input.reason,
    } as McpDirective);

    // The audit trail on /audit already carries every administrative act;
    // directive publishes belong there for the same reason grants and
    // suspensions do — "who decided this?" is answerable from one page. Same
    // transaction so a rolled-back directive does not leave an audit row
    // claiming it happened. `entityId` is the directive cursor so the row is
    // greppable back to the exact directive.
    await tx.insert(auditLog).values({
      id: newId("aud"),
      actorIdentityId: input.publishedBy,
      action: `mcp_directive.${input.kind.replace(".", "_")}_published`,
      entityType: "mcp_directive",
      entityId: row.cursor,
      after: {
        app: input.app,
        keyRef: input.keyRef ?? undefined,
        identityRef: input.identityRef ?? undefined,
        tool: input.tool ?? undefined,
        callsPerDay: input.callsPerDay ?? undefined,
        reason: input.reason ?? undefined,
      },
    });

    return row.cursor;
  });
}

/**
 * Reconcile one directive against the admin-local state tables.
 *
 * Also exported for a hypothetical replay tool — a state table that has
 * drifted from `mcp_directives` can be rebuilt by walking the stream and
 * calling this per row.
 */
export async function applyDirectiveToLocalState(db: Db, directive: McpDirective): Promise<void> {
  switch (directive.kind) {
    case "key.disable":
      await db
        .insert(mcpDisabledKeys)
        .values({
          app: directive.app,
          keyRef: directive.keyRef,
          reason: directive.reason ?? null,
        })
        .onConflictDoUpdate({
          target: [mcpDisabledKeys.app, mcpDisabledKeys.keyRef],
          set: { reason: directive.reason ?? null, appliedAt: new Date() },
        });
      return;
    case "key.enable":
      // The gateway's old (`suite-gateway`) and new spellings are one key, as
      // each product's rail reads them: enabling either clears both here too,
      // so the console never shows a park the product no longer holds.
      await db
        .delete(mcpDisabledKeys)
        .where(
          and(
            eq(mcpDisabledKeys.app, directive.app),
            inArray(mcpDisabledKeys.keyRef, keyRefSpellings(directive.keyRef)),
          ),
        );
      return;
    case "identity.disable":
      await db
        .insert(mcpDisabledIdentities)
        .values({
          app: directive.app,
          identityRef: directive.identityRef,
          reason: directive.reason ?? null,
        })
        .onConflictDoUpdate({
          target: [mcpDisabledIdentities.app, mcpDisabledIdentities.identityRef],
          set: { reason: directive.reason ?? null, appliedAt: new Date() },
        });
      return;
    case "identity.enable":
      await db
        .delete(mcpDisabledIdentities)
        .where(
          and(
            eq(mcpDisabledIdentities.app, directive.app),
            eq(mcpDisabledIdentities.identityRef, directive.identityRef),
          ),
        );
      return;
    case "tool.disable":
      await db
        .insert(mcpDisabledTools)
        .values({
          app: directive.app,
          tool: directive.tool,
          reason: directive.reason ?? null,
        })
        .onConflictDoUpdate({
          target: [mcpDisabledTools.app, mcpDisabledTools.tool],
          set: { reason: directive.reason ?? null, appliedAt: new Date() },
        });
      return;
    case "tool.enable":
      await db
        .delete(mcpDisabledTools)
        .where(
          and(eq(mcpDisabledTools.app, directive.app), eq(mcpDisabledTools.tool, directive.tool)),
        );
      return;
    case "app.limit.set":
      await db
        .insert(mcpToolCallLimits)
        .values({
          app: directive.app,
          tool: directive.tool,
          callsPerDay: directive.callsPerDay,
        })
        .onConflictDoUpdate({
          target: [mcpToolCallLimits.app, mcpToolCallLimits.tool],
          set: { callsPerDay: directive.callsPerDay, appliedAt: new Date() },
        });
      return;
    default: {
      const _: never = directive;
      return _;
    }
  }
}

/**
 * The state read admin's own MCP endpoint does before dispatching a tool.
 * One query joining nothing — indexed lookups on each of four small tables.
 * Same shape a producer builds in its own directive-state module, so the
 * `shouldRefuseMcpCall` boolean arithmetic is one function fleet-wide.
 */
export async function readAdminDirectiveState(
  db: Db,
  input: { keyRef: string; identityRef: string; tool: string },
): Promise<DirectiveState> {
  const app: AppId = "management";
  const [keyRow] = await db
    .select({ x: mcpDisabledKeys.keyRef })
    .from(mcpDisabledKeys)
    .where(and(eq(mcpDisabledKeys.app, app), eq(mcpDisabledKeys.keyRef, input.keyRef)))
    .limit(1);
  const [idRow] = await db
    .select({ x: mcpDisabledIdentities.identityRef })
    .from(mcpDisabledIdentities)
    .where(
      and(
        eq(mcpDisabledIdentities.app, app),
        eq(mcpDisabledIdentities.identityRef, input.identityRef),
      ),
    )
    .limit(1);
  const [toolRow] = await db
    .select({ x: mcpDisabledTools.tool })
    .from(mcpDisabledTools)
    .where(and(eq(mcpDisabledTools.app, app), eq(mcpDisabledTools.tool, input.tool)))
    .limit(1);
  const [limitRow] = await db
    .select({ callsPerDay: mcpToolCallLimits.callsPerDay })
    .from(mcpToolCallLimits)
    .where(and(eq(mcpToolCallLimits.app, app), eq(mcpToolCallLimits.tool, input.tool)))
    .limit(1);

  const toolCallLimit = limitRow?.callsPerDay ?? null;
  let toolCallsToday = 0;
  if (toolCallLimit !== null) {
    const [count] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(mcpCallEvents)
      .where(
        and(
          eq(mcpCallEvents.app, app),
          eq(mcpCallEvents.tool, input.tool),
          eq(mcpCallEvents.identityRef, input.identityRef),
          sql`${mcpCallEvents.startedAt} > now() - interval '1 day'`,
          sql`${mcpCallEvents.status} <> 'refused'`,
        ),
      );
    toolCallsToday = count?.n ?? 0;
  }

  return {
    keyDisabled: Boolean(keyRow),
    identityDisabled: Boolean(idRow),
    toolDisabled: Boolean(toolRow),
    toolCallLimit,
    toolCallsToday,
  };
}

/**
 * Direct-insert for admin's own MCP calls. Bypasses the outbox — admin IS
 * the receiver, so an HTTP hop to itself would be one round-trip of pure
 * ceremony. Same idempotency guarantee as the receiver: `(app, request_id)`
 * with `ON CONFLICT DO NOTHING`.
 */
export async function recordAdminMcpCall(db: Db, event: McpCallEvent): Promise<void> {
  await db
    .insert(mcpCallEvents)
    .values({
      id: newId("mce"),
      app: event.app,
      requestId: event.requestId,
      keyRef: event.keyRef,
      identityRef: event.identityRef,
      tool: event.tool,
      status: event.status,
      errorCode: event.errorCode,
      startedAt: new Date(event.startedAt),
      finishedAt: new Date(event.finishedAt),
      bytesIn: event.bytesIn,
      bytesOut: event.bytesOut,
    })
    .onConflictDoNothing({ target: [mcpCallEvents.app, mcpCallEvents.requestId] });
}

/**
 * Producer poll. Returns directives with cursor > `since` for the given app,
 * ordered ascending so the consumer can apply them in publish order.
 */
export async function readDirectives(
  db: Db,
  app: AppId,
  since: string,
  limit = 500,
): Promise<McpDirective[]> {
  const rows = await db
    .select()
    .from(mcpDirectives)
    .where(and(eq(mcpDirectives.app, app), gt(mcpDirectives.cursor, since)))
    .orderBy(mcpDirectives.cursor)
    .limit(limit);

  return rows.map(rowToDirective);
}

/** The console's "recent controls" read on the /mcp/controls page. */
export async function listRecentDirectives(db: Db, limit = 50) {
  return db
    .select()
    .from(mcpDirectives)
    .orderBy(desc(mcpDirectives.publishedAt))
    .limit(limit);
}

function rowToDirective(r: {
  cursor: string;
  kind: string;
  app: string;
  keyRef: string | null;
  identityRef: string | null;
  tool: string | null;
  callsPerDay: number | null;
  reason: string | null;
}): McpDirective {
  const app = r.app as AppId;
  switch (r.kind) {
    case "key.disable":
      return {
        kind: "key.disable",
        cursor: r.cursor,
        app,
        keyRef: r.keyRef!,
        ...(r.reason ? { reason: r.reason } : {}),
      };
    case "key.enable":
      return { kind: "key.enable", cursor: r.cursor, app, keyRef: r.keyRef! };
    case "identity.disable":
      return {
        kind: "identity.disable",
        cursor: r.cursor,
        app,
        identityRef: r.identityRef!,
        ...(r.reason ? { reason: r.reason } : {}),
      };
    case "identity.enable":
      return { kind: "identity.enable", cursor: r.cursor, app, identityRef: r.identityRef! };
    case "tool.disable":
      return {
        kind: "tool.disable",
        cursor: r.cursor,
        app,
        tool: r.tool!,
        ...(r.reason ? { reason: r.reason } : {}),
      };
    case "tool.enable":
      return { kind: "tool.enable", cursor: r.cursor, app, tool: r.tool! };
    case "app.limit.set":
      return {
        kind: "app.limit.set",
        cursor: r.cursor,
        app,
        tool: r.tool!,
        callsPerDay: r.callsPerDay,
      };
    default:
      throw new Error(`unknown directive kind: ${r.kind}`);
  }
}

export { MCP_DIRECTIVE_CURSOR_START };
