import { and, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import {
  auditEvents,
  mcpApiKeys,
  mcpCallOut,
  mcpDirectiveCursor,
  mcpDisabledIdentities,
  mcpDisabledKeys,
  mcpDisabledTools,
  mcpToolCallLimits,
} from "@/db/schema";
import {
  MCP_DIRECTIVE_CURSOR_START,
  type DirectiveState,
  type McpCallEvent,
  type McpDirective,
  type OutboxRow,
} from "@codefox/shared/contracts/mcp-events-client";
import { directiveExhaustive } from "@codefox/shared/contracts/mcp-events";
import { keyRefSpellings } from "@codefox/shared/mcp/gateway-key";

/**
 * Every directive apply is idempotent, which is what lets the applier re-drive a page after a crash. The
 * request path reads its state in one SELECT.
 */

/**
 * Default daily ceilings per (keyRef, tool) over a rolling 24h, so an uninstructed key cannot burn the
 * credit balance or the phone bill before an admin publishes a limit. Only the money, telephony and
 * destructive tools have one, and only while no admin limit row exists: `readDirectiveState` branches on
 * row presence. An `app.limit.set` with a null ceiling deletes the row, so uncapping a money tool means
 * setting a high number.
 */
/**
 * The door that wrote these rows is gone, but they still count toward the `prospect_import` tool's ceiling
 * for the day they were made in.
 */
export const GROWTH_IMPORT_ACTION = "prospect.imported_for_growth";

export const DEFAULT_TOOL_LIMITS: Record<string, number> = {
  enrich_contact: 200,
  prospect_import: 100,
  lusha_person_lookup: 200,
  prospect_search: 200,
  capture_from_linkedin: 200,
  capture_company_from_linkedin: 200,
  enrich_company: 200,
  start_call: 100,
  // Destructive lifecycle tools: a limit on how much an uninstructed key can archive, revoke or delete in a
  // day.
  set_user_disabled: 50,
  revoke_invite: 50,
  archive_contact: 50,
  disqualify_partner_lead: 50,
  remove_partner_agreement_file: 50,
  set_portal_account_disabled: 50,
  disconnect_mailbox: 50,
  revoke_mcp_key: 50,
  refresh_company_brand_kit: 100,
  bulk_enrich_contacts: 50,
};

/** Runs inside the caller's transaction. Idempotency is on `(app, requestId)` at the receiver. */
export async function enqueueMcpCall(
  db: DbOrTx,
  event: McpCallEvent,
): Promise<{ id: string }> {
  const id = newId("mco");
  await db.insert(mcpCallOut).values({ id, payload: event });
  return { id };
}

export async function readOutboxPending(
  db: DbOrTx,
  limit: number,
): Promise<OutboxRow[]> {
  const rows = await db
    .select({ id: mcpCallOut.id, payload: mcpCallOut.payload, attempts: mcpCallOut.attempts })
    .from(mcpCallOut)
    .where(isNull(mcpCallOut.postedAt))
    .orderBy(mcpCallOut.createdAt)
    .limit(limit);
  return rows.map((r) => ({
    id: r.id,
    event: r.payload as McpCallEvent,
    attempts: r.attempts,
  }));
}

/** The rows are kept, not deleted, so "did the batch land?" can be answered here. */
export async function markOutboxPosted(db: DbOrTx, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await db
    .update(mcpCallOut)
    .set({ postedAt: new Date() })
    .where(and(inArray(mcpCallOut.id, ids), isNull(mcpCallOut.postedAt)));
}

export async function recordOutboxFailure(
  db: DbOrTx,
  ids: string[],
  error: string,
): Promise<void> {
  if (ids.length === 0) return;
  await db
    .update(mcpCallOut)
    .set({ attempts: sql`${mcpCallOut.attempts} + 1`, lastError: error.slice(0, 500) })
    .where(inArray(mcpCallOut.id, ids));
}

export async function loadCursor(db: DbOrTx): Promise<string> {
  const row = (
    await db
      .select({ cursor: mcpDirectiveCursor.cursor })
      .from(mcpDirectiveCursor)
      .where(eq(mcpDirectiveCursor.id, "singleton"))
      .limit(1)
  )[0];
  return row?.cursor ?? MCP_DIRECTIVE_CURSOR_START;
}

export async function saveCursor(db: DbOrTx, cursor: string): Promise<void> {
  await db
    .insert(mcpDirectiveCursor)
    .values({ id: "singleton", cursor, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: mcpDirectiveCursor.id,
      set: { cursor, updatedAt: new Date() },
    });
}

/**
 * Idempotent: every kind is an upsert or a delete on a unique key. Throw on failure: the shared applier
 * only advances the cursor when this returns.
 */
export async function applyDirective(
  db: DbOrTx,
  directive: McpDirective,
): Promise<void> {
  const now = new Date();
  switch (directive.kind) {
    case "key.disable": {
      await db
        .insert(mcpDisabledKeys)
        .values({
          keyRef: directive.keyRef,
          reason: directive.reason ?? null,
          appliedAt: now,
        })
        .onConflictDoUpdate({
          target: mcpDisabledKeys.keyRef,
          set: { reason: directive.reason ?? null, appliedAt: now },
        });
      // Also stamp the local key row, so auth refuses even if the request-path check races the state read. The
      // join keeps this a no-op for a keyRef that belongs to a different product.
      await db
        .update(mcpApiKeys)
        .set({ disabledAt: now })
        .where(eq(mcpApiKeys.id, directive.keyRef));
      return;
    }
    case "key.enable": {
      // The gateway's old (`suite-gateway`) and new spellings are one key: enabling either clears both.
      await db.delete(mcpDisabledKeys).where(inArray(mcpDisabledKeys.keyRef, keyRefSpellings(directive.keyRef)));
      await db
        .update(mcpApiKeys)
        .set({ disabledAt: null })
        .where(eq(mcpApiKeys.id, directive.keyRef));
      return;
    }
    case "identity.disable": {
      await db
        .insert(mcpDisabledIdentities)
        .values({
          identityRef: directive.identityRef,
          reason: directive.reason ?? null,
          appliedAt: now,
        })
        .onConflictDoUpdate({
          target: mcpDisabledIdentities.identityRef,
          set: { reason: directive.reason ?? null, appliedAt: now },
        });
      return;
    }
    case "identity.enable": {
      await db
        .delete(mcpDisabledIdentities)
        .where(eq(mcpDisabledIdentities.identityRef, directive.identityRef));
      return;
    }
    case "tool.disable": {
      await db
        .insert(mcpDisabledTools)
        .values({
          tool: directive.tool,
          reason: directive.reason ?? null,
          appliedAt: now,
        })
        .onConflictDoUpdate({
          target: mcpDisabledTools.tool,
          set: { reason: directive.reason ?? null, appliedAt: now },
        });
      return;
    }
    case "tool.enable": {
      await db.delete(mcpDisabledTools).where(eq(mcpDisabledTools.tool, directive.tool));
      return;
    }
    case "app.limit.set": {
      // A `null` callsPerDay means unset: clear the row, so a row's presence is itself the fact that a ceiling
      // exists.
      if (directive.callsPerDay === null) {
        await db.delete(mcpToolCallLimits).where(eq(mcpToolCallLimits.tool, directive.tool));
        return;
      }
      await db
        .insert(mcpToolCallLimits)
        .values({
          tool: directive.tool,
          callsPerDay: directive.callsPerDay,
          appliedAt: now,
        })
        .onConflictDoUpdate({
          target: mcpToolCallLimits.tool,
          set: { callsPerDay: directive.callsPerDay, appliedAt: now },
        });
      return;
    }
    default:
      return directiveExhaustive(directive);
  }
}

interface DirectiveStateInput {
  keyRef: string;
  identityRef: string;
  tool: string;
}

/**
 * The refusal decision itself lives in the shared `shouldRefuseMcpCall`. `toolCallsToday` counts this
 * identity's calls to this tool in the last 24h from the outbox; refused calls do not consume the ceiling.
 */
export async function readDirectiveState(
  db: DbOrTx,
  input: DirectiveStateInput,
): Promise<DirectiveState> {
  const [keyRow, idRow, toolRow, limitRow, countRow] = await Promise.all([
    db
      .select({ keyRef: mcpDisabledKeys.keyRef })
      .from(mcpDisabledKeys)
      // A row parked under the gateway's old spelling still parks it.
      .where(inArray(mcpDisabledKeys.keyRef, keyRefSpellings(input.keyRef)))
      .limit(1)
      .then((r) => r[0] ?? null),
    db
      .select({ identityRef: mcpDisabledIdentities.identityRef })
      .from(mcpDisabledIdentities)
      .where(eq(mcpDisabledIdentities.identityRef, input.identityRef))
      .limit(1)
      .then((r) => r[0] ?? null),
    db
      .select({ tool: mcpDisabledTools.tool })
      .from(mcpDisabledTools)
      .where(eq(mcpDisabledTools.tool, input.tool))
      .limit(1)
      .then((r) => r[0] ?? null),
    db
      .select({ callsPerDay: mcpToolCallLimits.callsPerDay })
      .from(mcpToolCallLimits)
      .where(eq(mcpToolCallLimits.tool, input.tool))
      .limit(1)
      .then((r) => r[0] ?? null),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(mcpCallOut)
      .where(
        and(
          gte(mcpCallOut.createdAt, new Date(Date.now() - 24 * 60 * 60 * 1000)),
          sql`${mcpCallOut.payload} ->> 'tool' = ${input.tool}`,
          sql`${mcpCallOut.payload} ->> 'identityRef' = ${input.identityRef}`,
          sql`${mcpCallOut.payload} ->> 'status' <> 'refused'`,
          // A query that did not run, because another record type in it was refused.
          sql`${mcpCallOut.payload} ->> 'errorCode' IS DISTINCT FROM 'not_run'`,
        ),
      )
      .then((r) => r[0] ?? { n: 0 }),
  ]);
  // Imports the same person made through Growth's door count against the tool's ceiling as well (one ceiling, both ways).
  const throughGrowth =
    input.tool === "prospect_import"
      ? ((
          await db
            .select({ n: sql<number>`count(*)::int` })
            .from(auditEvents)
            .where(and(eq(auditEvents.action, GROWTH_IMPORT_ACTION), eq(auditEvents.actorUserId, input.identityRef), gte(auditEvents.createdAt, new Date(Date.now() - 24 * 60 * 60 * 1000))))
        )[0]?.n ?? 0)
      : 0;

  // An admin row wins on presence; the built-in default applies only when there is none (null = uncapped).
  const toolCallLimit = limitRow ? limitRow.callsPerDay : (DEFAULT_TOOL_LIMITS[input.tool] ?? null);

  return {
    keyDisabled: keyRow !== null,
    identityDisabled: idRow !== null,
    toolDisabled: toolRow !== null,
    toolCallLimit,
    toolCallsToday: countRow.n
      + throughGrowth,
  };
}
