import "server-only";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import type { InferInsertModel } from "drizzle-orm";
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
import {
  MCP_DIRECTIVE_CURSOR_START,
  type AppId,
  type McpCallEvent,
  type McpDirective,
} from "@codefox/shared/contracts/mcp-events.ts";
import type { DirectiveState } from "@codefox/shared/contracts/mcp-events-client.ts";
import { keyRefSpellings } from "@codefox/shared/mcp/gateway-key.ts";

/**
 * {@link ingestEvents} is idempotent by `(app, request_id)`, so a producer's retry is not a failure. {@link
 * publishDirective} reads `max(cursor)` and inserts in one transaction, and the unique `(app, cursor)` index
 * stops two publishers tying. The signatures are checked in the routes.
 */

type Db = NodePgDatabase<Record<string, unknown>>;

interface IngestResult {
  inserted: number;
  /** An idempotent retry, not an error. */
  duplicates: number;
}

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

export interface CallerIdentity {
  identityId: string;
  name: string | null;
  email: string;
  kind: "person" | "agent";
}

/**
 * Keyed `${app}:${identityRef}`. A `management` row carries the `idn_` id itself; a product row its own user
 * id, found through `app_identities`. A ref nobody is linked to is absent, and the page shows it raw.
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
 * A call through the gateway is written twice, here and by the product that ran it, with no id in common, so a
 * total of calls counts this app's rows alone.
 */
export const GATEWAY_APP = "management" satisfies AppId;

/**
 * The cursor is `max(cursor) + 1`, assigned inside the transaction so the read is serialized with the insert.
 * `publishedBy` is the acting admin's identity id, from the session.
 */
interface PublishInput {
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

  // The publish and Admin's own apply are one transaction: Admin does not poll itself, so its `management` state
  // must change with the insert. For every other app the local copy is only what the console shows; the product
  // applies the directive itself.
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

    // In the same transaction, so a rolled-back directive leaves no audit row. `entityId` is the directive's
    // cursor.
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

/** Exported so a drifted state table can be rebuilt by walking the stream. */
async function applyDirectiveToLocalState(db: Db, directive: McpDirective): Promise<void> {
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
      // The gateway's old (`suite-gateway`) and new spellings are one key: enabling either clears both, so the
      // console never shows a park the product no longer holds.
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

/** The same shape a product builds, so `shouldRefuseMcpCall` is one function everywhere. */
export async function readAdminDirectiveState(
  db: Db,
  input: {
    keyRef: string;
    identityRef: string;
    tool: string;
    /**
     * The same tool's other recorded name, whose calls count toward its cap: the gateway checks
     * `admin_list_people`, and Admin's hooks record `list_people`.
     */
    alsoRecordedAs?: string;
  },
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
          inArray(mcpCallEvents.tool, input.alsoRecordedAs ? [input.tool, input.alsoRecordedAs] : [input.tool]),
          eq(mcpCallEvents.identityRef, input.identityRef),
          sql`${mcpCallEvents.startedAt} > now() - interval '1 day'`,
          sql`${mcpCallEvents.status} <> 'refused'`,
          // A query that did not run, because another record type in it was refused.
          sql`${mcpCallEvents.errorCode} IS DISTINCT FROM 'not_run'`,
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

/** No outbox: Admin IS the receiver. The same `(app, request_id)` idempotency. */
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

/** Ascending, so the consumer applies them in publish order. */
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

export async function listDirectives(db: Db) {
  return db.select().from(mcpDirectives).orderBy(mcpDirectives.app, mcpDirectives.cursor);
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
