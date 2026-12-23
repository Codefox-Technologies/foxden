/**
 * The producer half of the MCP audit rail. Tables stay in each product and must stay identical. Inert when
 * `config()` is null: the rail must never become a hard dependency of the MCP handler.
 */

import { randomBytes } from "node:crypto";
import { and, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import type { AppId } from "../contracts/events.ts";
import { directiveExhaustive } from "../contracts/mcp-events.ts";
import type { McpDispatchHooks } from "./server.ts";
import { keyRefSpellings } from "./gateway-key.ts";
import {
  MCP_DIRECTIVE_CURSOR_START,
  MCP_EVENT_VERSION,
  createMcpDirectiveApplier,
  createMcpEventProducer,
  shouldRefuseMcpCall,
  type DirectiveState,
  type McpCallEvent,
  type McpDirective,
  type OutboxRow,
  type Refusal,
} from "../contracts/mcp-events-client.ts";

const CURSOR_SINGLETON = "singleton";
const POLL_INTERVAL_MS = 60_000;
const FLUSH_BATCH_SIZE = 100;
const CALLS_PER_DAY_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Opaque column: drizzle's `PgColumn` is nominal across package copies; the parity test checks the schema. */
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Col = any;

export interface McpAuditTables {
  callOut: {
    id: Col;
    payload: Col;
    createdAt: Col;
    postedAt: Col;
    attempts: Col;
    lastError: Col;
  };
  directiveCursor: { id: Col; cursor: Col; updatedAt: Col };
  disabledKeys: { keyRef: Col; reason: Col; appliedAt: Col };
  disabledIdentities: { identityRef: Col; reason: Col; appliedAt: Col };
  disabledTools: { tool: Col; reason: Col; appliedAt: Col };
  toolCallLimits: { tool: Col; callsPerDay: Col; appliedAt: Col };
}

/** The query builders, table types erased once at this seam. */
/* eslint-disable @typescript-eslint/no-explicit-any */
interface AnyDb {
  select: (fields?: Record<string, unknown>) => any;
  insert: (table: unknown) => any;
  update: (table: unknown) => any;
  delete: (table: unknown) => any;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export interface DirectiveStateInput {
  keyRef: string;
  identityRef: string;
  tool: string;
  nowMs?: number;
}

export interface McpAuditRailOptions<TDb> {
  app: AppId;
  db: TDb;
  tables: McpAuditTables;
  /** Admin origin + feed secret, or null when unwired. Read per call so a restart picks up new env. */
  config: () => { origin: string; secret: string } | null;
  newOutboxId: () => string;
}

export interface McpAuditRail<TDb> {
  readonly app: AppId;
  mcpAuditConfigured(): boolean;
  /** Append one call event after every dispatch; the receiver dedups on `(app, requestId)`. */
  enqueueMcpCallOut(event: McpCallEvent, dbx?: TDb): Promise<{ id: string }>;
  loadCursor(): Promise<string>;
  saveCursor(cursor: string): Promise<void>;
  applyDirective(directive: McpDirective, dbx?: TDb): Promise<void>;
  readDirectiveState(input: DirectiveStateInput): Promise<DirectiveState>;
  /** The state read composed with the shared decision. */
  shouldRefuseCall(input: DirectiveStateInput): Promise<Refusal>;
  /** Poll + flush at most once a minute, single-flight. Never throws: the handler awaits it before dispatch. */
  runMcpMaintenanceIfStale(nowMs?: number): Promise<void>;
  /** Test-only: reset the poll cache between suites. */
  _resetPollCacheForTest(): void;
}

interface PollCache {
  polledAt: number;
  inFlight: Promise<void> | null;
}

export function createMcpAuditRail<TDb>(options: McpAuditRailOptions<TDb>): McpAuditRail<TDb> {
  const { app, tables, config, newOutboxId } = options;
  // Widened once; the schema-parity test checks what the compiler cannot.
  const db = options.db as AnyDb;

  /** Pinned to globalThis per app so Next's dev hot reload keeps the staleness clock. */
  function pollCache(): PollCache {
    const bag = globalThis as unknown as Record<string, PollCache | undefined>;
    const key = `__mcpAuditPoll_${app}`;
    return (bag[key] ??= { polledAt: 0, inFlight: null });
  }

  async function readOutboxPending(limit: number): Promise<OutboxRow[]> {
    const rows = (await db
      .select({ id: tables.callOut.id, payload: tables.callOut.payload, attempts: tables.callOut.attempts })
      .from(tables.callOut)
      .where(isNull(tables.callOut.postedAt))
      .orderBy(tables.callOut.createdAt)
      .limit(limit)) as Array<{ id: string; payload: unknown; attempts: number }>;
    return rows.map((r) => ({ id: r.id, event: r.payload as McpCallEvent, attempts: r.attempts }));
  }

  /** Stamps `posted_at`; rows are kept so "did the batch land?" stays answerable. */
  async function markOutboxPosted(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await db
      .update(tables.callOut)
      .set({ postedAt: new Date() })
      .where(and(inArray(tables.callOut.id, ids), isNull(tables.callOut.postedAt)));
  }

  async function recordOutboxFailure(ids: string[], error: string): Promise<void> {
    if (ids.length === 0) return;
    await db
      .update(tables.callOut)
      .set({ attempts: sql`${tables.callOut.attempts} + 1`, lastError: error.slice(0, 500) })
      .where(inArray(tables.callOut.id, ids));
  }

  const rail: McpAuditRail<TDb> = {
    app,

    mcpAuditConfigured() {
      return config() !== null;
    },

    async enqueueMcpCallOut(event, dbx) {
      const id = newOutboxId();
      const target = (dbx ?? options.db) as AnyDb;
      await target.insert(tables.callOut).values({ id, payload: event });
      return { id };
    },

    async loadCursor() {
      const row = (
        await db
          .select({ cursor: tables.directiveCursor.cursor })
          .from(tables.directiveCursor)
          .where(eq(tables.directiveCursor.id, CURSOR_SINGLETON))
          .limit(1)
      )[0] as { cursor: string } | undefined;
      return row?.cursor ?? MCP_DIRECTIVE_CURSOR_START;
    },

    async saveCursor(cursor) {
      const updatedAt = new Date();
      await db
        .insert(tables.directiveCursor)
        .values({ id: CURSOR_SINGLETON, cursor, updatedAt })
        .onConflictDoUpdate({ target: tables.directiveCursor.id, set: { cursor, updatedAt } });
    },

    /**
     * Fold one directive; idempotent. Unknown targets are not errors. `key.disable` never stamps `api_keys`: the MCP
     * key is also the REST credential.
     */
    async applyDirective(directive, dbx) {
      const target = (dbx ?? options.db) as AnyDb;
      const appliedAt = new Date();
      switch (directive.kind) {
        case "key.disable":
          await target
            .insert(tables.disabledKeys)
            .values({ keyRef: directive.keyRef, reason: directive.reason ?? null, appliedAt })
            .onConflictDoUpdate({
              target: tables.disabledKeys.keyRef,
              set: { reason: directive.reason ?? null, appliedAt },
            });
          return;
        case "key.enable":
          // The gateway's old and new spellings are one key: enabling either clears both.
          await target
            .delete(tables.disabledKeys)
            .where(inArray(tables.disabledKeys.keyRef, keyRefSpellings(directive.keyRef)));
          return;
        case "identity.disable":
          await target
            .insert(tables.disabledIdentities)
            .values({ identityRef: directive.identityRef, reason: directive.reason ?? null, appliedAt })
            .onConflictDoUpdate({
              target: tables.disabledIdentities.identityRef,
              set: { reason: directive.reason ?? null, appliedAt },
            });
          return;
        case "identity.enable":
          await target
            .delete(tables.disabledIdentities)
            .where(eq(tables.disabledIdentities.identityRef, directive.identityRef));
          return;
        case "tool.disable":
          await target
            .insert(tables.disabledTools)
            .values({ tool: directive.tool, reason: directive.reason ?? null, appliedAt })
            .onConflictDoUpdate({
              target: tables.disabledTools.tool,
              set: { reason: directive.reason ?? null, appliedAt },
            });
          return;
        case "tool.enable":
          await target.delete(tables.disabledTools).where(eq(tables.disabledTools.tool, directive.tool));
          return;
        case "app.limit.set":
          // Null ceiling = unset: a row's presence means a ceiling exists.
          if (directive.callsPerDay === null) {
            await target.delete(tables.toolCallLimits).where(eq(tables.toolCallLimits.tool, directive.tool));
            return;
          }
          await target
            .insert(tables.toolCallLimits)
            .values({ tool: directive.tool, callsPerDay: directive.callsPerDay, appliedAt })
            .onConflictDoUpdate({
              target: tables.toolCallLimits.tool,
              set: { callsPerDay: directive.callsPerDay, appliedAt },
            });
          return;
        default:
          return directiveExhaustive(directive);
      }
    },

    /** The dispatch-path state read, one round trip. Refused calls don't consume the ceiling, so being over it isn't self-sustaining. */
    async readDirectiveState(input) {
      const since = new Date((input.nowMs ?? Date.now()) - CALLS_PER_DAY_WINDOW_MS);
      const [keyRow, identityRow, toolRow, limitRow] = await Promise.all([
        db
          .select({ keyRef: tables.disabledKeys.keyRef })
          .from(tables.disabledKeys)
          // A row parked under the gateway's old spelling still parks it.
          .where(inArray(tables.disabledKeys.keyRef, keyRefSpellings(input.keyRef)))
          .limit(1)
          .then((r: unknown[]) => r[0] ?? null),
        db
          .select({ identityRef: tables.disabledIdentities.identityRef })
          .from(tables.disabledIdentities)
          .where(eq(tables.disabledIdentities.identityRef, input.identityRef))
          .limit(1)
          .then((r: unknown[]) => r[0] ?? null),
        db
          .select({ tool: tables.disabledTools.tool })
          .from(tables.disabledTools)
          .where(eq(tables.disabledTools.tool, input.tool))
          .limit(1)
          .then((r: unknown[]) => r[0] ?? null),
        db
          .select({ callsPerDay: tables.toolCallLimits.callsPerDay })
          .from(tables.toolCallLimits)
          .where(eq(tables.toolCallLimits.tool, input.tool))
          .limit(1)
          .then((r: unknown[]) => (r[0] as { callsPerDay: number | null } | undefined) ?? null),
      ]);

      const toolCallLimit = limitRow?.callsPerDay ?? null;
      let toolCallsToday = 0;
      if (toolCallLimit !== null) {
        const countRow = (
          await db
            .select({ n: sql<number>`count(*)::int` })
            .from(tables.callOut)
            .where(
              and(
                gte(tables.callOut.createdAt, since),
                sql`${tables.callOut.payload} ->> 'tool' = ${input.tool}`,
                sql`${tables.callOut.payload} ->> 'identityRef' = ${input.identityRef}`,
                sql`${tables.callOut.payload} ->> 'status' <> 'refused'`,
                // A query that did not run, because another record type in it was refused.
                sql`${tables.callOut.payload} ->> 'errorCode' IS DISTINCT FROM 'not_run'`,
              ),
            )
        )[0] as { n: number } | undefined;
        toolCallsToday = countRow?.n ?? 0;
      }

      return {
        keyDisabled: keyRow !== null,
        identityDisabled: identityRow !== null,
        toolDisabled: toolRow !== null,
        toolCallLimit,
        toolCallsToday,
      };
    },

    async shouldRefuseCall(input) {
      return shouldRefuseMcpCall(await rail.readDirectiveState(input));
    },

    runMcpMaintenanceIfStale(nowMs: number = Date.now()) {
      const cfg = config();
      if (!cfg) return Promise.resolve();
      const cache = pollCache();
      if (nowMs - cache.polledAt < POLL_INTERVAL_MS) return Promise.resolve();
      if (cache.inFlight) return cache.inFlight;

      cache.inFlight = (async () => {
        const producer = createMcpEventProducer({
          adminOrigin: cfg.origin,
          secret: cfg.secret,
          app,
          batchSize: FLUSH_BATCH_SIZE,
          store: {
            readPending: readOutboxPending,
            markPosted: markOutboxPosted,
            recordFailure: recordOutboxFailure,
          },
        });
        const applier = createMcpDirectiveApplier({
          adminOrigin: cfg.origin,
          secret: cfg.secret,
          app,
          cursor: { load: rail.loadCursor, save: rail.saveCursor },
          apply: (directive) => rail.applyDirective(directive),
        });

        // Independent levers; the applier only advances past applied directives, so a partial page self-heals.
        const [applied, flushed] = await Promise.all([applier.poll(), producer.flush()]);
        if (!applied.ok) console.warn(`[mcp-directives] apply failed: ${applied.error}`);
        if (!flushed.ok) console.warn(`[mcp-directives] flush failed: ${flushed.error}`);

        cache.polledAt = nowMs;
      })().finally(() => {
        cache.inFlight = null;
      });

      return cache.inFlight;
    },

    _resetPollCacheForTest() {
      const bag = globalThis as unknown as Record<string, PollCache | undefined>;
      delete bag[`__mcpAuditPoll_${app}`];
    },
  };

  return rail;
}

export interface McpDispatchHooksOptions<Ctx> {
  /** Prefix of the per-app unique outbox requestId: `cor` → `cor_<24 hex>`. */
  requestIdPrefix: string;
  /** The key and the identity a call ran as, read off the product's context. */
  refs: (ctx: Ctx) => { keyRef: string; identityRef: string };
}

/**
 * The rail as `runToolCall`'s hooks (`./server.ts`). None may fail the request path: the dispatcher swallows a
 * throwing hook, and all are inert when the console is not wired.
 */
export function createMcpDispatchHooks<Ctx, TDb>(
  rail: McpAuditRail<TDb>,
  options: McpDispatchHooksOptions<Ctx>,
): McpDispatchHooks<Ctx> {
  const { requestIdPrefix, refs } = options;
  return {
    maintenance: () => rail.runMcpMaintenanceIfStale(),
    checkRefusal: async ({ ctx, tool }) => {
      const decision = await rail.shouldRefuseCall({ ...refs(ctx), tool });
      return decision.refuse ? decision.code : null;
    },
    audit: (event) => {
      // Fire-and-forget: a failed insert loses one audit row, not one answer. A query is waited for: a script runs many
      // in a row, and a daily cap counts these rows.
      const recorded = rail
        .enqueueMcpCallOut({
          v: MCP_EVENT_VERSION,
          app: rail.app,
          // Per-app unique: the receiver dedups on (app, requestId).
          requestId: `${requestIdPrefix}_${randomBytes(12).toString("hex")}`,
          ...refs(event.ctx),
          tool: event.tool,
          status: event.status,
          errorCode: event.errorCode,
          bytesIn: event.bytesIn,
          bytesOut: event.bytesOut,
          startedAt: event.startedAt.toISOString(),
          finishedAt: event.finishedAt.toISOString(),
        })
        .then(
          () => {},
          (e: unknown) => console.warn("[mcp-audit] enqueue failed:", e),
        );
      return event.tool.startsWith("query.") ? recorded : undefined;
    },
  };
}

/** The tables under the names `db/chassis-schema.ts` gives them. */
export interface McpAuditSchema {
  mcpCallOut: McpAuditTables["callOut"];
  mcpDirectiveCursor: McpAuditTables["directiveCursor"];
  mcpDisabledKeys: McpAuditTables["disabledKeys"];
  mcpDisabledIdentities: McpAuditTables["disabledIdentities"];
  mcpDisabledTools: McpAuditTables["disabledTools"];
  mcpToolCallLimits: McpAuditTables["toolCallLimits"];
}

export interface ProductAuditRailOptions<TDb, Ctx> extends McpDispatchHooksOptions<Ctx> {
  app: AppId;
  /** The product's database, asked for on first use, so that importing the binding opens no pool. */
  db: () => TDb;
  schema: McpAuditSchema;
  /** The product's environment, read per call: the rail is inert until both halves of the Admin link are set. */
  env: () => { CODEFOX_AUTH_ORIGIN?: string | undefined; CODEFOX_AUTH_FEED_SECRET?: string | undefined };
  newOutboxId: () => string;
}

export interface ProductAuditRail<TDb, Ctx> {
  rail(): McpAuditRail<TDb>;
  /** What the product's tool endpoint passes to the dispatcher. */
  hooks(): McpDispatchHooks<Ctx>;
}

/**
 * For a product on the chassis tables; each is made once, on first use. The product states its app id, database,
 * tables, id generator, request id prefix, and which key and person a call ran as.
 */
export function productAuditRail<TDb, Ctx>(options: ProductAuditRailOptions<TDb, Ctx>): ProductAuditRail<TDb, Ctx> {
  const { app, schema, env, newOutboxId, requestIdPrefix, refs } = options;
  let made: McpAuditRail<TDb> | undefined;
  let hooks: McpDispatchHooks<Ctx> | undefined;
  const rail = () =>
    (made ??= createMcpAuditRail<TDb>({
      app,
      db: options.db(),
      tables: {
        callOut: schema.mcpCallOut,
        directiveCursor: schema.mcpDirectiveCursor,
        disabledKeys: schema.mcpDisabledKeys,
        disabledIdentities: schema.mcpDisabledIdentities,
        disabledTools: schema.mcpDisabledTools,
        toolCallLimits: schema.mcpToolCallLimits,
      },
      config: () => {
        const e = env();
        return e.CODEFOX_AUTH_ORIGIN && e.CODEFOX_AUTH_FEED_SECRET
          ? { origin: e.CODEFOX_AUTH_ORIGIN, secret: e.CODEFOX_AUTH_FEED_SECRET }
          : null;
      },
      newOutboxId,
    }));
  return { rail, hooks: () => (hooks ??= createMcpDispatchHooks(rail(), { requestIdPrefix, refs })) };
}
