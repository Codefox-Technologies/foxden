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
 * Arctic's producer half of the fleet-wide MCP audit rail.
 *
 * Storage lives in `lib/schema.pg.sql`:
 *
 *  - `mcp_call_out`        — the outbox. One row per tool call, inserted
 *                            transactionally with the dispatch in mcp-server.
 *  - `mcp_directive_cursor` — the applier's fold cursor (singleton row).
 *  - `mcp_disabled_connections` / `_identities` / `_tools` — the disable sets
 *                            the request handler consults BEFORE dispatch.
 *  - `mcp_tool_call_limits` — per-tool ceiling; NULL means uncapped.
 *
 * The shared client
 * (`@codefox/shared/contracts/mcp-events-client.ts`) already owns the HMAC
 * transport, the outbox reader/marker interface, the applier's poll loop, and
 * `shouldRefuseMcpCall`. Everything in this file is the Postgres-shaped storage
 * behind those interfaces, plus a single-flight guard that piggybacks the
 * poll on Arctic's own MCP request handler — no cron, no Next background job.
 *
 * **`keyRef` in Arctic is always the gateway's** (`foxden_gateway`, the value
 * `McpAuthCtx.tokenId` carries): the suite token is the only
 * way into /api/mcp. Arctic's retired OAuth grants (`oauth_tokens`, whose
 * `disabled_at` this file used to dual-write) are no longer read or written;
 * the table stays in the schema.
 *
 * Every function is a no-op when the console isn't wired (`CODEFOX_AUTH_ORIGIN`
 * + `CODEFOX_AUTH_FEED_SECRET` missing) — the audit rail must never become a
 * hard dependency of the MCP handler.
 */

const APP = "recall" as const;
const CURSOR_SINGLETON = "singleton";
const POLL_INTERVAL_MS = 60_000;
const FLUSH_BATCH_SIZE = 100;
/** Rolling day window for the per-tool ceiling — matches admin's `callsPerDay`. */
const CALLS_PER_DAY_WINDOW_SEC = 24 * 60 * 60;

/**
 * Insert one outbox row. Called from the MCP tool-dispatch path after every
 * call — success, failure, or refused. Safe to call with no DB configured or
 * with the audit rail unconfigured; both drop the event on the floor rather
 * than throwing on the request path (matching the access-feed decoupling
 * invariant read in the other direction — audit must not gate serving).
 *
 * Idempotency: the receiver dedups by `(app, requestId)`, so a retried enqueue
 * from a re-driven handler that generates the same requestId is inert on the
 * far side. That is the caller's responsibility — this function trusts its
 * input.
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
      // A row whose payload is unparseable was written by an incompatible
      // build — never dispatched, so mark it posted to drain and forget. The
      // alternative is a stuck outbox that permanently blocks newer rows.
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

/** Mark a batch as posted. Runs after a 2xx from admin's `/api/mcp/events`. */
async function markPosted(db: Sql, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await db`update mcp_call_out set posted_at = ${Math.floor(Date.now() / 1000)} where id in ${db(ids)}`;
}

/** Increment attempts and record the last error. Retried on the next flush. */
async function recordFailure(db: Sql, ids: string[], error: string): Promise<void> {
  if (ids.length === 0) return;
  await db`
    update mcp_call_out
       set attempts = attempts + 1,
           last_error = ${error.slice(0, 500)}
     where id in ${db(ids)}`;
}

/** Current cursor position, defaulting to the start sentinel. */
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
 * Apply one directive to Arctic's local state. Idempotent by construction —
 * every kind is upsert-or-delete. A directive that names something Arctic
 * cannot honour (a `key.disable` for a keyRef no call carries any more)
 * is intentionally not an error: admin publishes desired state, Arctic
 * reconciles what it can, and the next poll re-asserts on drift.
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
      // The gateway's old and new spellings are one key: enabling either clears both, as in Fennec and the shared rail.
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

/**
 * Build the DirectiveState the shared `shouldRefuseMcpCall` needs, in one
 * cheap round of small SELECTs. Read on the tool-dispatch hot path — every
 * lookup is a primary-key hit.
 */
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

  // Independent primary-key lookups, so they go out together rather than one
  // round trip after another on every tool call. The call count below depends
  // on the limit, so it stays a second step.
  // Every spelling the gateway's keyRef was ever written under matches: a row parked before the
  // rename (`codefox_gateway`) still parks the gateway (`keyRefSpellings` narrows an
  // ordinary key back to itself).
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

  // Rolling window over this identity's calls of this tool. Counts every
  // outbox row (success, fail, refused) — the ceiling is a runaway-loop
  // backstop, not a per-status budget. `payload` is JSON in a TEXT column,
  // cast to jsonb for the lookup.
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

/** Convenience wrapper that composes the state read with the shared decision. */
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

/**
 * Pin the poll cache to globalThis so Next dev-mode hot reload does not
 * reset the staleness clock on every edit (mirrors `lib/access.ts` /
 * `feed-runtime.ts`'s cache-pinning pattern).
 */
function pollCache(): PollCache {
  const bag = globalThis as unknown as { __arcticMcpPoll?: PollCache };
  return (bag.__arcticMcpPoll ??= { polledAt: 0, inFlight: null });
}

/**
 * Trigger the directive poll if we haven't polled in the last minute, and no
 * more than one at a time. Idle when unconfigured, and does not throw — the
 * MCP handler awaits this synchronously before dispatching a tool call and
 * cannot afford to fail on a network hiccup.
 *
 * Also flushes the outbox in the same visit: the two are cheap and both benefit
 * from a per-request cadence rather than a cron the deploy doesn't run.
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

    // Log failures; never let one lever's problem block the other. The applier
    // returns ok:false for a bad response, and only advances the cursor to the
    // last successfully applied directive, so a partial page self-heals.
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

/** Test-only: pending rows a flush would send. Same shape the shared reader uses. */
export async function _readOutboxForTest(limit: number): Promise<OutboxRow[]> {
  const db = getDb();
  if (!db) return [];
  return readPendingRows(db, limit);
}

/** Test-only: reset the module-level poll cache between suites. */
export function _resetPollCacheForTest(): void {
  const bag = globalThis as unknown as { __arcticMcpPoll?: PollCache };
  delete bag.__arcticMcpPoll;
}
