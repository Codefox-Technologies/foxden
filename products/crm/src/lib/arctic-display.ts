import { arcticBookingPath } from "@codefox/shared/contracts/arctic-fennec.ts";
import { ARCTIC_BOOKING_SOURCE } from "@/modules/activities/sources";

const LEGACY_ARCTIC_ORIGIN = /^https?:\/\/recall\.codefox\.ai(?=\/|$)/i;

/** Canonicalize a stored legacy meeting URL without changing the stored payload. */
export function arcticDisplayUrl(value: string): string {
  return value.replace(LEGACY_ARCTIC_ORIGIN, "https://meet.codefox.ai");
}

/**
 * Null when there is none. A stored URL is shown only when it is http(s) on Arctic's own configured origin
 * (a legacy host is mapped first); otherwise the link is built from the meeting id. Nothing stored is ever
 * rendered as an `href` on its own word.
 */
export function arcticMeetingLink(
  meeting: { url?: string | null; id?: string | null },
  arcticOrigin: string | null,
): string | null {
  if (!arcticOrigin) return null;
  let origin: string;
  try {
    origin = new URL(arcticOrigin).origin;
  } catch {
    return null;
  }
  if (meeting.url) {
    try {
      const stored = new URL(arcticDisplayUrl(meeting.url));
      if ((stored.protocol === "https:" || stored.protocol === "http:") && stored.origin === origin) return stored.href;
    } catch {
      // Not an address: fall through to the id.
    }
  }
  return meeting.id ? `${origin}/?meeting=${encodeURIComponent(meeting.id)}` : null;
}

/** Only a meeting Arctic filed (`payload.source` is `recall`), or one booked there. */
export function arcticMeetingLinkFromPayload(payload: unknown, arcticOrigin: string | null): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const p = payload as { source?: unknown; recallUrl?: unknown; recallMeetingId?: unknown; bookingId?: unknown };
  if (p.source === ARCTIC_BOOKING_SOURCE && arcticOrigin && typeof p.bookingId === "string") {
    return `${arcticOrigin.replace(/\/+$/, "")}${arcticBookingPath(p.bookingId)}`;
  }
  if (p.source !== "recall") return null;
  return arcticMeetingLink(
    {
      url: typeof p.recallUrl === "string" ? p.recallUrl : null,
      id: typeof p.recallMeetingId === "string" ? p.recallMeetingId : null,
    },
    arcticOrigin,
  );
}

export function arcticDisplayText(value: string): string {
  return arcticDisplayUrl(value).replace(/^recall-meeting:\s*/i, "Arctic meeting: ");
}

/** The stored dedupe key does not change. */
export function webhookKeyLabel(key: string): string {
  return key.replace(/^recall:/, "arctic:");
}

/** Key-aware: a customer's prose is not rewritten because it contains an ordinary "recall". */
export function arcticDataForDisplay(value: unknown, field?: string): unknown {
  if (Array.isArray(value)) return value.map((child) => arcticDataForDisplay(child, field));
  // A Date has no enumerable own keys, so the object branch below would rewrite it to `{}`.
  if (value instanceof Date) return value;
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => {
        const displayKey =
          key === "recallUrl"
            ? "arcticUrl"
            : key === "recallMeetingId"
              ? "arcticMeetingId"
              : key;
        return [displayKey, arcticDataForDisplay(child, key)];
      }),
    );
  }
  if (typeof value !== "string") return value;
  if (field === "source" && value === "recall") return "Arctic";
  if (field === "idempotencyKey") return webhookKeyLabel(value);
  return arcticDisplayText(value);
}
