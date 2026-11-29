import { and, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import {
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
 * The Fennec side of the fleet-wide MCP audit rail. Two directions:
 *
 * - Outbox writes (`enqueueMcpCall`) — one row per MCP tool dispatch,
 *   transactional with the call. `readOutboxPending` / `markOutboxPosted` /
 *   `recordOutboxFailure` are what the shared `createMcpEventProducer` calls
 *   from the worker; the shapes here are dictated by that contract's
 *   `OutboxStore` port so this module is a plain adapter.
 *
 * - Directive apply (`applyDirective`, `loadCursor`, `saveCursor`) — the
 *   worker polls admin, hands each directive to `applyDirective`, then
 *   advances the cursor. Every apply is idempotent: a `key.disable` for an
 *   already-disabled key is a no-op, a `tool.enable` for a tool that was
 *   never disabled is a no-op. That is what lets the applier re-drive a
 *   page after a crash without divergence.
 *
 * - Request-path read (`readDirectiveState`) — the MCP request handler
 *   passes the result of one SELECT to `shouldRefuseMcpCall`. Kept to a
 *   single call so the audit rail costs one RTT on the hot path, not four.
 */

/**
 * Default per-tool daily ceilings — safety floors an admin can raise or override
 * via the `app.limit.set` limit directive, counted per (keyRef, tool) per rolling
 * 24h. They apply ONLY to the money/telephony tools (Lusha credits + CloudTalk
 * dials) and the destructive lifecycle tools, and ONLY when no admin limit row exists — a present row always wins, so
 * the branch in `readDirectiveState` is on ROW PRESENCE, not the nullable value.
 * (In this product an `app.limit.set` with a null ceiling deletes the row, so
 * "uncap a money tool" means setting an explicit high number, not clearing it
 * back to this floor.) Denial-of-wallet guard: without these, an uninstructed key
 * could burn the credit balance or the phone bill unbounded before an admin ever
 * publishes a limit.
 */
export const DEFAULT_TOOL_LIMITS: Record<string, number> = {
  enrich_contact: 200,
  bulk_enrich_contacts: 50,
  prospect_import: 100,
  lusha_person_lookup: 200,
  prospect_search: 200,
  capture_from_linkedin: 200,
  capture_company_from_linkedin: 200,
  enrich_company: 200,
  refresh_company_brand_kit: 100,
  start_call: 100,
  // Destructive lifecycle tools: a floor on how much an
  // uninstructed key can archive, revoke or delete in a day.
  set_user_disabled: 50,
  revoke_invite: 50,
  revoke_mcp_key: 50,
  archive_contact: 50,
  archive_campaign: 50,
  delete_campaign: 50,
  disqualify_partner_lead: 50,
  remove_partner_agreement_file: 50,
  set_portal_account_disabled: 50,
  disconnect_google: 50,
};

/**
 * Append one MCP call event to the outbox. Runs inside whatever tx the
 * caller passes (the MCP dispatch wrapper opens its own so a failed insert
 * never becomes a silent drop). Idempotency is on `(app, requestId)` at the
 * receiver — we just generate the row here.
 */
export async function enqueueMcpCall(
  db: DbOrTx,
  event: McpCallEvent,
): Promise<{ id: string }> {
  const id = newId("mco");
  await db.insert(mcpCallOut).values({ id, payload: event });
  return { id };
}

/** FIFO over pending rows. Retried rows come back with an incremented
 *  `attempts` because `recordOutboxFailure` bumps the counter — the shared
 *  producer contract uses that to bound how noisy a failing outbox gets. */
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

/** Stamps `posted_at`. The rows are kept, not deleted — a small window of
 *  observability lets the "did the batch land?" question be answered from
 *  the local DB without pulling admin. Ops can vacuum on their own schedule. */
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
 * Reconcile one directive into local state. Idempotent by construction —
 * every kind is either an upsert or a delete on a unique key. Missing a
 * directive is not a leak because the next poll re-asserts the whole page
 * from `since`, and the shared applier only advances the cursor when this
 * function returns without throwing.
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
      // Also stamp the local key row so the auth path can refuse quickly if the
      // request-path check ever races the state read. The join keeps this a
      // no-op for a keyRef that belongs to a different product's outbox.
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
      // A `null` callsPerDay means "unset" — clear the row rather than store
      // a null-limit sentinel, so the presence of a row is itself the fact
      // "a ceiling exists for this tool".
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
 * The one SELECT the request handler runs before dispatching a tool. Returns
 * the shape `shouldRefuseMcpCall` expects — the boolean arithmetic lives in
 * the shared module so a `refused` event and the same event's reason string
 * are answered by the same code across every producer.
 *
 * `toolCallsToday` counts this identity's calls to this tool in the last 24h,
 * from the outbox itself (`created_at >= now - 1d`, statuses other than
 * `refused` — refused calls do not consume the ceiling). Same "count from
 * your own local truth" pattern the shared contract's comment names.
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
          // JSONB path predicates — mcpCallOut.payload is the raw McpCallEvent.
          sql`${mcpCallOut.payload} ->> 'tool' = ${input.tool}`,
          sql`${mcpCallOut.payload} ->> 'identityRef' = ${input.identityRef}`,
          sql`${mcpCallOut.payload} ->> 'status' <> 'refused'`,
        ),
      )
      .then((r) => r[0] ?? { n: 0 }),
  ]);

  // Admin row wins on presence; only when there is no row does the built-in
  // default floor apply (null = uncapped, for tools with no default).
  const toolCallLimit = limitRow ? limitRow.callsPerDay : (DEFAULT_TOOL_LIMITS[input.tool] ?? null);

  return {
    keyDisabled: keyRow !== null,
    identityDisabled: idRow !== null,
    toolDisabled: toolRow !== null,
    toolCallLimit,
    toolCallsToday: countRow.n,
  };
}
