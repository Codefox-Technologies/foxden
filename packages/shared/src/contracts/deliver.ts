/** `resolveDestination` gets the event's org; a `null` answer skips the send. */

import type { CodefoxEvent } from "./events.ts";
import { IDEMPOTENCY_HEADER, SIGNATURE_HEADER, idempotencyKey, signBody } from "./hmac.ts";

export interface Destination {
  url: string;
  secret: string;
}

export interface DeliverOptions {
  event: CodefoxEvent;
  /** `null` means the org doesn't export; delivery is skipped silently. */
  resolveDestination: (orgId: string) => Promise<Destination | null> | Destination | null;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** Must never receive payload content. */
  onError?: (info: { eventId: string; type: string; reason: string }) => void;
  /**
   * Read the receiver's JSON answer into `answer`. Off by default. One that is not JSON, or is past `maxAnswerBytes`
   * (default 64 KiB), is `undefined` and the event is still delivered.
   */
  readAnswer?: boolean;
  maxAnswerBytes?: number;
}

export type DeliveryResult =
  | { status: "skipped" }
  | { status: "delivered"; answer?: unknown }
  | { status: "failed"; reason: string };

/** Best-effort: never throws, so an export can't fail its trigger. Enqueue if you need retries. */
export async function deliverEvent(options: DeliverOptions): Promise<DeliveryResult> {
  const { event, resolveDestination, timeoutMs = 5000, fetchImpl = fetch, onError } = options;
  const destination = await resolveDestination(event.orgId);
  if (!destination) return { status: "skipped" };

  const body = JSON.stringify(event);
  try {
    const res = await fetchImpl(destination.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [SIGNATURE_HEADER]: signBody(body, destination.secret),
        [IDEMPOTENCY_HEADER]: idempotencyKey(event),
      },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const reason = `http_${res.status}`;
      onError?.({ eventId: event.id, type: event.type, reason });
      return { status: "failed", reason };
    }
    if (!options.readAnswer) return { status: "delivered" };
    return { status: "delivered", answer: await readAnswer(res, options.maxAnswerBytes ?? 64 * 1024) };
  } catch (err) {
    // Coarse reason only — a raw error can carry attendee emails or summary content.
    const reason = err instanceof Error ? err.name : "transport_error";
    onError?.({ eventId: event.id, type: event.type, reason });
    return { status: "failed", reason };
  }
}

/** The receiver's answer as JSON, or undefined when there is none worth reading. Never throws: the event was delivered. */
async function readAnswer(res: Response, maxBytes: number): Promise<unknown> {
  try {
    const text = await res.text();
    return text.length > maxBytes ? undefined : (JSON.parse(text) as unknown);
  } catch {
    return undefined;
  }
}
