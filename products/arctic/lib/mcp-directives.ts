import "server-only";
import { adminFeed } from "./admin-feed";
import { randomBytes } from "node:crypto";
import {
  createMcpDirectiveApplier,
  createMcpEventProducer,
  MCP_DIRECTIVE_CURSOR_START,
  shouldRefuseMcpCall,
  type DirectiveState,
  type McpCallEvent,
  type McpDirective,
  type OutboxRow,
  type Refusal,
} from "@codefox/shared/contracts/mcp-events-client.ts";
import { keyRefSpellings } from "@codefox/shared/mcp/gateway-key.ts";
import { getDb, type Sql } from "./db";

/**
 * The audit rail's Postgres storage: the outbox, the directive cursor and the disable sets asked before each
 * call. Polled from the tool handler itself, so it needs no cron. `keyRef` is always the gateway's. Everything
 * here does nothing while Admin is not connected: the audit must never be a hard dependency of a tool call.
 */

const APP = "recall" as const;
const CURSOR_SINGLETON = "singleton";
const POLL_INTERVAL_MS = 60_000;
const FLUSH_BATCH_SIZE = 100;
/** Matches Admin's `callsPerDay`. */
const CALLS_PER_DAY_WINDOW_SEC = 24 * 60 * 60;

/**
 * After every call: success, failure or refused. Never throws on the request path. The receiver dedupes by
 * `(app, requestId)`, so the caller must keep the requestId on a retry.
 */
export async function enqueueMcpCallOut(
  event: McpCallEvent,
  nowMs: number = Date.now()
): Promise<void> {
  const db = getDb();
  if (!db) return;
  const id = `mcpo_${randomBytes(8).toString("hex")}`;
  await db`
    insert into mcp_call_out (id, payload, created_at)
    values (${id}, ${JSON.stringify(event)}, ${Math.floor(nowMs / 1000)})`;
}

async function readPendingRows(db: Sql, limit: number): Promise<OutboxRow[]> {
  const rows = await db<{ id: string; payload: string; attempts: number }[]>`
    select id, payload, attempts
      from mcp_call_out
     where posted_at is null
     order by created_at asc, seq asc
     limit ${limit}`;
  const out: OutboxRow[] = [];
  for (const r of rows) {
    let event: McpCallEvent;
    try {
      event = JSON.parse(r.payload) as McpCallEvent;
    } catch {
      // Written by an incompatible build: marked posted, or it would block newer rows for good.
      await db`
        update mcp_call_out set posted_at = ${Math.floor(Date.now() / 1000)},
               last_error = 'unparseable payload'
         where id = ${r.id}`;
      continue;
    }
    out.push({ id: r.id, event, attempts: r.attempts });
  }
  return out;
}

async function markPosted(db: Sql, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await db`update mcp_call_out set posted_at = ${Math.floor(Date.now() / 1000)} where id in ${db(ids)}`;
}

async function recordFailure(db: Sql, ids: string[], error: string): Promise<void> {
  if (ids.length === 0) return;
  await db`
    update mcp_call_out
       set attempts = attempts + 1,
           last_error = ${error.slice(0, 500)}
     where id in ${db(ids)}`;
}

/** The start sentinel when there is none. */
export async function readDirectiveCursor(): Promise<string> {
  const db = getDb();
  if (!db) return MCP_DIRECTIVE_CURSOR_START;
  const [row] = await db<{ cursor: string }[]>`
    select cursor from mcp_directive_cursor where id = ${CURSOR_SINGLETON}`;
  return row?.cursor ?? MCP_DIRECTIVE_CURSOR_START;
}

async function saveDirectiveCursor(cursor: string, nowMs: number = Date.now()): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db`
    insert into mcp_directive_cursor (id, cursor, updated_at)
    values (${CURSOR_SINGLETON}, ${cursor}, ${Math.floor(nowMs / 1000)})
    on conflict (id) do update set cursor = excluded.cursor, updated_at = excluded.updated_at`;
}

/**
 * Idempotent. A directive Arctic cannot honour is not an error: Admin publishes the desired state and the next
 * poll asserts it again.
 */
export async function applyDirective(
  directive: McpDirective,
  nowMs: number = Date.now()
): Promise<void> {
  const db = getDb();
  if (!db) return;
  const nowSec = Math.floor(nowMs / 1000);

  switch (directive.kind) {
    case "key.disable": {
      await db`
        insert into mcp_disabled_connections (key_ref, reason, applied_at)
        values (${directive.keyRef}, ${directive.reason ?? null}, ${nowSec})
        on conflict (key_ref) do update set reason = excluded.reason, applied_at = excluded.applied_at`;
      return;
    }
    case "key.enable": {
      // The gateway's old and new spellings are one key: enabling either clears both.
      await db`delete from mcp_disabled_connections where key_ref in ${db(keyRefSpellings(directive.keyRef))}`;
      return;
    }
    case "identity.disable": {
      await db`
        insert into mcp_disabled_identities (identity_ref, reason, applied_at)
        values (${directive.identityRef}, ${directive.reason ?? null}, ${nowSec})
        on conflict (identity_ref) do update set reason = excluded.reason, applied_at = excluded.applied_at`;
      return;
    }
    case "identity.enable": {
      await db`delete from mcp_disabled_identities where identity_ref = ${directive.identityRef}`;
      return;
    }
    case "tool.disable": {
      await db`
        insert into mcp_disabled_tools (tool, reason, applied_at)
        values (${directive.tool}, ${directive.reason ?? null}, ${nowSec})
        on conflict (tool) do update set reason = excluded.reason, applied_at = excluded.applied_at`;
      return;
    }
    case "tool.enable": {
      await db`delete from mcp_disabled_tools where tool = ${directive.tool}`;
      return;
    }
    case "app.limit.set": {
      await db`
        insert into mcp_tool_call_limits (tool, calls_per_day, applied_at)
        values (${directive.tool}, ${directive.callsPerDay}, ${nowSec})
        on conflict (tool) do update set calls_per_day = excluded.calls_per_day, applied_at = excluded.applied_at`;
      return;
    }
  }
}

/** On the path of every tool call: primary-key lookups only. */
export async function readDirectiveState(input: {
  keyRef: string;
  identityRef: string;
  tool: string;
  nowMs?: number;
}): Promise<DirectiveState> {
  const db = getDb();
  if (!db) {
    return {
      keyDisabled: false,
      identityDisabled: false,
      toolDisabled: false,
      toolCallLimit: null,
      toolCallsToday: 0,
    };
  }
  const nowSec = Math.floor((input.nowMs ?? Date.now()) / 1000);
  const sinceSec = nowSec - CALLS_PER_DAY_WINDOW_SEC;

  // Sent together, not one after another; the call count depends on the limit, so it comes second. Every
  // spelling of the gateway's keyRef matches, so a row written under the old name still parks it.
  const [disabledConnection, disabledIdentity, disabledTool, [limitRow]] = await Promise.all([
    db`select 1 from mcp_disabled_connections where key_ref in ${db(keyRefSpellings(input.keyRef))} limit 1`,
    db`select 1 from mcp_disabled_identities where identity_ref = ${input.identityRef} limit 1`,
    db`select 1 from mcp_disabled_tools where tool = ${input.tool} limit 1`,
    db<{ calls_per_day: number | null }[]>`
      select calls_per_day from mcp_tool_call_limits where tool = ${input.tool} limit 1`,
  ]);
  const keyDisabled = disabledConnection.length > 0;
  const identityDisabled = disabledIdentity.length > 0;
  const toolDisabled = disabledTool.length > 0;
  const toolCallLimit = limitRow?.calls_per_day ?? null;

  // Counts every outbox row, whatever its outcome: the ceiling is a backstop against a runaway loop.
  let toolCallsToday = 0;
  if (toolCallLimit !== null) {
    const [countRow] = await db<{ n: number }[]>`
      select count(*) as n from mcp_call_out
       where created_at >= ${sinceSec}
         and payload::jsonb->>'tool' = ${input.tool}
         and payload::jsonb->>'identityRef' = ${input.identityRef}`;
    toolCallsToday = countRow?.n ?? 0;
  }

  return { keyDisabled, identityDisabled, toolDisabled, toolCallLimit, toolCallsToday };
}

export async function shouldRefuseArcticMcpCall(input: {
  keyRef: string;
  identityRef: string;
  tool: string;
  nowMs?: number;
}): Promise<Refusal> {
  return shouldRefuseMcpCall(await readDirectiveState(input));
}

interface PollCache {
  polledAt: number;
  inFlight: Promise<void> | null;
}

/** On globalThis, so dev hot reload does not reset the clock. */
function pollCache(): PollCache {
  const bag = globalThis as unknown as { __arcticMcpPoll?: PollCache };
  return (bag.__arcticMcpPoll ??= { polledAt: 0, inFlight: null });
}

/**
 * At most once a minute and one at a time. Never throws: the MCP handler awaits it before each call. Also
 * flushes the outbox.
 */
export function runMcpMaintenanceIfStale(nowMs: number = Date.now()): Promise<void> {
  const cfg = adminFeed();
  if (!cfg) return Promise.resolve();
  const cache = pollCache();
  if (nowMs - cache.polledAt < POLL_INTERVAL_MS) return Promise.resolve();
  if (cache.inFlight) return cache.inFlight;

  cache.inFlight = (async () => {
    const db = getDb();
    if (!db) return;

    const producer = createMcpEventProducer({
      adminOrigin: cfg.origin,
      secret: cfg.secret,
      app: APP,
      batchSize: FLUSH_BATCH_SIZE,
      store: {
        async readPending(limit) {
          return readPendingRows(db, limit);
        },
        async markPosted(ids) {
          await markPosted(db, ids);
        },
        async recordFailure(ids, error) {
          await recordFailure(db, ids, error);
        },
      },
    });

    const applier = createMcpDirectiveApplier({
      adminOrigin: cfg.origin,
      secret: cfg.secret,
      app: APP,
      cursor: {
        async load() {
          return readDirectiveCursor();
        },
        async save(cursor) {
          await saveDirectiveCursor(cursor);
        },
      },
      async apply(directive) {
        await applyDirective(directive);
      },
    });

    // Neither step's failure blocks the other. The cursor only moves to the last directive applied, so a partial
    // page heals itself.
    const applyResult = await applier.poll();
    if (!applyResult.ok) {
      console.warn(`[mcp-directives] apply failed: ${applyResult.error}`);
    }
    const flushResult = await producer.flush();
    if (!flushResult.ok) {
      console.warn(`[mcp-directives] flush failed: ${flushResult.error}`);
    }

    cache.polledAt = nowMs;
  })().finally(() => {
    cache.inFlight = null;
  });

  return cache.inFlight;
}
