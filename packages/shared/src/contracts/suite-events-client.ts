/**
 * The producer half of the suite event feed: flush a product's event outbox to Admin.
 * The twin of `createMcpEventProducer` (`./mcp-events-client.ts`), over the same HMAC rail
 * (the pushing app's own feed secret, `${timestamp}.${body}`), for the same reason: the
 * product owns its outbox table, this module owns the wire. Run it from the product's
 * worker or a timer, never on a request path.
 */

import { SIGNATURE_HEADER, signBody, signedBodyPayload } from "./hmac.ts";
import { FEED_HTTP_TIMEOUT_MS, TIMESTAMP_HEADER } from "./feed-client.ts";
import type { AppId } from "./events.ts";
import { isContentRefusal, postIsolating, type SendOutcome } from "./outbox-isolate.ts";
import {
  MAX_SUITE_EVENTS_PER_BATCH,
  SUITE_EVENT_PRODUCTS,
  SUITE_EVENT_VERSION,
  type SuiteEvent,
  type SuiteEventBatch,
} from "./suite-events.ts";

export const SUITE_EVENTS_INGEST_PATH = "/api/events";

export interface SuiteEventOutboxRow {
  id: string;
  event: SuiteEvent;
}

/** The product's outbox table, as three queries. `readPending` is FIFO and skips rows already posted. */
export interface SuiteEventOutboxStore {
  readPending(limit: number): Promise<SuiteEventOutboxRow[]>;
  markPosted(ids: string[]): Promise<void>;
  recordFailure(ids: string[], error: string): Promise<void>;
}

export interface SuiteEventProducerConfig {
  adminOrigin: string;
  /** The per-app secret from Admin's FEED_SECRET_<APP> (the one the access feed and MCP rail use). */
  secret: string;
  app: AppId;
  store: SuiteEventOutboxStore;
  batchSize?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

export interface SuiteEventFlushResult {
  ok: boolean;
  posted: number;
  idle: boolean;
  error?: string;
}

/** Admin is idempotent on `(product, id)`, so a retried batch is safe. */
export function createSuiteEventProducer(config: SuiteEventProducerConfig) {
  const {
    adminOrigin,
    secret,
    app,
    store,
    batchSize = MAX_SUITE_EVENTS_PER_BATCH,
    timeoutMs = FEED_HTTP_TIMEOUT_MS,
    fetchImpl = fetch,
    now = () => new Date(),
  } = config;
  const origin = adminOrigin.replace(/\/+$/, "");

  /** One signed POST of these rows. A refusal of the content is told apart from a failure of the delivery. */
  async function send(rows: SuiteEventOutboxRow[]): Promise<SendOutcome> {
    const batch: SuiteEventBatch = { v: SUITE_EVENT_VERSION, events: rows.map((r) => r.event) };
    const body = JSON.stringify(batch);
    const timestamp = Math.floor(now().getTime() / 1000).toString();

    let response: Response;
    try {
      response = await fetchImpl(`${origin}${SUITE_EVENTS_INGEST_PATH}`, {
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
    const text = await response.text().catch(() => "");
    const error = `admin returned ${response.status}: ${text.slice(0, 300)}`;
    return { kind: isContentRefusal(response.status) ? "refused" : "failed", error };
  }

  async function flush(): Promise<SuiteEventFlushResult> {
    const rows = await store.readPending(batchSize);
    if (rows.length === 0) return { ok: true, posted: 0, idle: true };
    const ids = (group: SuiteEventOutboxRow[]) => group.map((r) => r.id);
    let error: string | undefined;
    const note = (message: string) => void (error ??= message);

    // A row for another product would be refused by Admin (the secret is per app); say so here instead, and post the
    // rest so it cannot hold them back. It stays in the outbox with its failure recorded.
    const mine = rows.filter((r) => SUITE_EVENT_PRODUCTS[r.event.product] === app);
    const foreign = rows.filter((r) => SUITE_EVENT_PRODUCTS[r.event.product] !== app);
    if (foreign.length > 0) {
      const message = "outbox holds an event for another product";
      await store.recordFailure(ids(foreign), message);
      note(message);
    }
    if (mine.length === 0) return { ok: false, posted: 0, idle: false, error };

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
