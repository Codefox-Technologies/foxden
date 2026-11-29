/**
 * Sending a contract event. `resolveDestination` is handed the event's org and
 * a `null` answer skips the send; whether that lookup differs per org is the
 * caller's. Arctic's CRM bridge answers one destination for every org on its
 * box (CRM_WEBHOOK_URL).
 */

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
}

export type DeliveryResult =
  | { status: "skipped" }
  | { status: "delivered" }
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
    return { status: "delivered" };
  } catch (err) {
    // Coarse reason only — a raw error can carry attendee emails or summary content.
    const reason = err instanceof Error ? err.name : "transport_error";
    onError?.({ eventId: event.id, type: event.type, reason });
    return { status: "failed", reason };
  }
}
