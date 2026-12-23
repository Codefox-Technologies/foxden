/**
 * The producer half of the suite event feed.
 * Run it from a worker or a timer, never on a request path.
 */

import {
  SUITE_SUBSCRIPTION_VERSION,
  suiteSubscriptionAnswerSchema,
  suiteSubscriptionRequestSchema,
  type SuiteEventSubscriberApp,
  type SuiteSubscriptionAnswer,
} from "./suite-event-subscribers.ts";
import { FEED_HTTP_TIMEOUT_MS } from "./feed-client.ts";
import type { AppId } from "./events.ts";
import { isContentRefusal, postIsolating, type SendOutcome } from "./outbox-isolate.ts";
import {
  MAX_SUITE_EVENTS_PER_BATCH,
  SUITE_EVENT_PRODUCTS,
  SUITE_EVENT_VERSION,
  type SuiteEvent,
  type SuiteEventBatch,
  type SuiteEventType,
} from "./suite-events.ts";
import { eventsFollow, eventsTell } from "../suite/to-admin-messages.ts";
import { tellAdmin } from "../suite/to-admin.ts";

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

    let response: Response;
    try {
      const signal = AbortSignal.timeout(timeoutMs);
      response = await tellAdmin(eventsTell, batch, { app, origin, secret, signal, now, fetchImpl });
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

    // The secret is per app, so Admin would refuse a row for another product: it stays in the outbox with its failure
    // recorded, and the rest are posted.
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

/** Why an ask got no answer: each one a different thing for a person to do. */
export type SuiteSubscriptionFailure =
  /** Admin is older than this message. */
  | "not_offered"
  /** Admin did not take the signature, or has no feed secret for the product. */
  | "refused"
  /** Admin cannot name the product's origin, so it has nowhere to deliver. */
  | "no_origin"
  /** No answer, or a 5xx: tried again. */
  | "unreachable"
  /** An answer this side cannot read. */
  | "unreadable";

export type SuiteSubscriptionResult = { ok: true; answer: SuiteSubscriptionAnswer } | { ok: false; why: SuiteSubscriptionFailure };

/** Asks Admin for the product's subscription. Never throws: run it from a job, which decides when to try again. */
export async function askSuiteSubscription(input: {
  adminOrigin: string;
  /** The product's own feed secret (`CODEFOX_AUTH_FEED_SECRET`). */
  secret: string;
  app: SuiteEventSubscriberApp;
  types: readonly SuiteEventType[];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => Date;
}): Promise<SuiteSubscriptionResult> {
  const ask = suiteSubscriptionRequestSchema.parse({ v: SUITE_SUBSCRIPTION_VERSION, app: input.app, types: [...input.types] });
  const fetchImpl = input.fetchImpl ?? fetch;
  const signal = AbortSignal.timeout(input.timeoutMs ?? FEED_HTTP_TIMEOUT_MS);
  let res: Response;
  try {
    res = await tellAdmin(eventsFollow, ask, { app: input.app, origin: input.adminOrigin, secret: input.secret, signal, now: input.now, fetchImpl });
  } catch {
    // Never the error itself: it can carry the URL it failed on.
    return { ok: false, why: "unreachable" };
  }
  const json: unknown = await res.json().catch(() => undefined);
  if (res.status === 404) return { ok: false, why: "not_offered" };
  if (res.status === 401 || res.status === 403) return { ok: false, why: "refused" };
  if (res.status === 409 && (json as { error?: unknown } | undefined)?.error === "no_origin") return { ok: false, why: "no_origin" };
  if (!res.ok) return { ok: false, why: res.status >= 500 ? "unreachable" : "unreadable" };
  const answer = suiteSubscriptionAnswerSchema.safeParse(json);
  return answer.success ? { ok: true, answer: answer.data } : { ok: false, why: "unreadable" };
}
