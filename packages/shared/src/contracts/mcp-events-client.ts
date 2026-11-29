/**
 * The producer half of the MCP audit rail: flush a product's outbox to admin, and apply admin's
 * directive stream. Products own the outbox and directive-state tables; this module stays off
 * the request path (the dispatcher reads state itself and calls {@link shouldRefuseMcpCall}).
 */

import { SIGNATURE_HEADER, signBody, signedBodyPayload } from "./hmac.ts";
import {
  FEED_HTTP_TIMEOUT_MS,
  TIMESTAMP_HEADER,
  feedSigningPayload,
} from "./feed-client.ts";
import { isContentRefusal, postIsolating, type SendOutcome } from "./outbox-isolate.ts";
import {
  MCP_DIRECTIVE_CURSOR_START,
  MCP_EVENT_VERSION,
  MAX_EVENTS_PER_BATCH,
  mcpDirectivePageSchema,
  mcpEventBatchSchema,
  type AppId,
  type McpCallEvent,
  type McpDirective,
  type McpEventBatch,
} from "./mcp-events.ts";

export interface OutboxRow {
  id: string;
  event: McpCallEvent;
  attempts: number;
}

export interface OutboxStore {
  /** FIFO; previously failed rows come back with incremented `attempts`. */
  readPending(limit: number): Promise<OutboxRow[]>;
  /** Atomic with respect to `readPending`. */
  markPosted(ids: string[]): Promise<void>;
  recordFailure(ids: string[], error: string): Promise<void>;
}

export interface ProducerConfig {
  adminOrigin: string;
  /** The per-app secret from admin's FEED_SECRET_<APP>. */
  secret: string;
  app: AppId;
  store: OutboxStore;
  /** The receiver caps at 500. */
  batchSize?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

export interface FlushResult {
  ok: boolean;
  posted: number;
  idle: boolean;
  error?: string;
}

/** Receiver is idempotent on `(app, request_id)`, so a retried batch is safe. */
export function createMcpEventProducer(config: ProducerConfig) {
  const {
    adminOrigin,
    secret,
    app,
    store,
    batchSize = MAX_EVENTS_PER_BATCH,
    timeoutMs = FEED_HTTP_TIMEOUT_MS,
    fetchImpl = fetch,
    now = () => new Date(),
  } = config;
  const origin = adminOrigin.replace(/\/+$/, "");

  /** One signed POST of these rows. A refusal of the content is told apart from a failure of the delivery. */
  async function send(rows: OutboxRow[]): Promise<SendOutcome> {
    const batch: McpEventBatch = { v: MCP_EVENT_VERSION, events: rows.map((r) => r.event) };
    const body = JSON.stringify(batch);
    const timestamp = Math.floor(now().getTime() / 1000).toString();

    let response: Response;
    try {
      response = await fetchImpl(`${origin}/api/mcp/events`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          [TIMESTAMP_HEADER]: timestamp,
          [SIGNATURE_HEADER]: signBody(signedBodyPayload(timestamp, body), secret),
        },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      return { kind: "failed", error: error instanceof Error ? error.message : String(error) };
    }

    if (response.ok) return { kind: "accepted" };
    const bodyText = await response.text().catch(() => "");
    const error = `admin returned ${response.status}: ${bodyText.slice(0, 300)}`;
    return { kind: isContentRefusal(response.status) ? "refused" : "failed", error };
  }

  async function flush(): Promise<FlushResult> {
    const rows = await store.readPending(batchSize);
    if (rows.length === 0) return { ok: true, posted: 0, idle: true };
    const ids = (group: OutboxRow[]) => group.map((r) => r.id);
    let error: string | undefined;
    const note = (message: string) => void (error ??= message);

    // A row for another app cannot be delivered under this secret: it stays in the outbox with its failure recorded
    // and the rest are posted, so it cannot hold them back.
    const mine = rows.filter((r) => r.event.app === app);
    const foreign = rows.filter((r) => r.event.app !== app);
    if (foreign.length > 0) {
      const message = "outbox mixed app ids";
      await store.recordFailure(ids(foreign), message);
      note(message);
    }
    if (mine.length === 0) return { ok: false, posted: 0, idle: false, error };

    // A refused batch is halved to find the rows Admin will not take, and the rest are posted. Nothing is dropped:
    // a refused row stays pending with its failure recorded, because a growing outbox is visible and a lost batch is not.
    const result = await postIsolating(mine, send);
    if (result.accepted.length > 0) await store.markPosted(ids(result.accepted));
    for (const group of [...result.refused, ...result.failed]) {
      await store.recordFailure(ids(group.rows), group.error);
      note(group.error);
    }
    const ok = error === undefined;
    return { ok, posted: result.accepted.length, idle: ok && rows.length < batchSize, ...(error === undefined ? {} : { error }) };
  }

  return { flush };
}

export interface DirectiveCursorStore {
  load(): Promise<string>;
  save(cursor: string): Promise<void>;
}

/** A directive the product can't honour is a no-op, not an error; the next poll re-asserts. */
export type DirectiveApplier = (directive: McpDirective) => Promise<void>;

export interface ApplierConfig {
  adminOrigin: string;
  secret: string;
  app: AppId;
  cursor: DirectiveCursorStore;
  apply: DirectiveApplier;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

export interface ApplyResult {
  ok: boolean;
  applied: number;
  cursor: string;
  error?: string;
}

/** The cursor never advances past a directive whose apply threw; the next poll re-delivers it. */
export function createMcpDirectiveApplier(config: ApplierConfig) {
  const {
    adminOrigin,
    secret,
    app,
    cursor: cursorStore,
    apply,
    timeoutMs = FEED_HTTP_TIMEOUT_MS,
    fetchImpl = fetch,
    now = () => new Date(),
  } = config;
  const origin = adminOrigin.replace(/\/+$/, "");

  async function poll(): Promise<ApplyResult> {
    const since = (await cursorStore.load()) || MCP_DIRECTIVE_CURSOR_START;
    const fail = (error: string): ApplyResult => ({ ok: false, applied: 0, cursor: since, error });

    // Encode every parameter so the signed path matches what Next hands the server.
    const path =
      `/api/mcp/directives?app=${encodeURIComponent(app)}` +
      `&since=${encodeURIComponent(since)}`;
    const timestamp = Math.floor(now().getTime() / 1000).toString();

    let response: Response;
    try {
      response = await fetchImpl(`${origin}${path}`, {
        method: "GET",
        headers: {
          accept: "application/json",
          [TIMESTAMP_HEADER]: timestamp,
          [SIGNATURE_HEADER]: signBody(feedSigningPayload(timestamp, path), secret),
        },
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      return fail(`admin returned ${response.status}: ${body.slice(0, 300)}`);
    }

    const parsed = mcpDirectivePageSchema.safeParse(await response.json());
    if (!parsed.success) {
      return fail(`directive page failed validation: ${parsed.error.issues[0]?.message}`);
    }

    let lastGoodCursor = since;
    let applied = 0;

    for (const directive of parsed.data.directives) {
      try {
        await apply(directive);
        lastGoodCursor = directive.cursor;
        applied++;
      } catch (error) {
        await cursorStore.save(lastGoodCursor);
        return {
          ok: false,
          applied,
          cursor: lastGoodCursor,
          error: `apply threw on ${directive.kind}@${directive.cursor}: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }

    const persist = parsed.data.directives.length > 0 ? lastGoodCursor : parsed.data.nextCursor;
    if (persist !== since) await cursorStore.save(persist);
    return { ok: true, applied, cursor: persist };
  }

  return { poll };
}

export interface DirectiveState {
  keyDisabled: boolean;
  identityDisabled: boolean;
  toolDisabled: boolean;
  /** `null` = no ceiling, otherwise refuse when the running count is >=. */
  toolCallLimit: number | null;
  /** Calls by this identity to this tool in the rolling day, computed by the producer. */
  toolCallsToday: number;
}

export type RefusalCode =
  | "key_disabled"
  | "identity_disabled"
  | "tool_disabled"
  | "tool_call_limit_exceeded";

export type Refusal = { refuse: true; code: RefusalCode } | { refuse: false };

/** Checks narrowest first (key, identity, tool, ceiling) so the reason reported is the most specific. */
export function shouldRefuseMcpCall(state: DirectiveState): Refusal {
  if (state.keyDisabled) return { refuse: true, code: "key_disabled" };
  if (state.identityDisabled) return { refuse: true, code: "identity_disabled" };
  if (state.toolDisabled) return { refuse: true, code: "tool_disabled" };
  if (state.toolCallLimit !== null && state.toolCallsToday >= state.toolCallLimit) {
    return { refuse: true, code: "tool_call_limit_exceeded" };
  }
  return { refuse: false };
}

export {
  MCP_DIRECTIVE_CURSOR_START,
  MCP_EVENT_VERSION,
  type McpCallEvent,
  type McpDirective,
  type McpEventBatch,
};

export { mcpEventBatchSchema, mcpDirectivePageSchema };
