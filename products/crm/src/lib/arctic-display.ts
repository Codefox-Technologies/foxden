const LEGACY_ARCTIC_ORIGIN = /^https?:\/\/recall\.codefox\.ai(?=\/|$)/i;

/** Canonicalize a stored legacy meeting URL without changing the stored payload. */
export function arcticDisplayUrl(value: string): string {
  return value.replace(LEGACY_ARCTIC_ORIGIN, "https://meet.codefox.ai");
}

/**
 * The address that opens a meeting in Arctic, or null. A stored URL is shown only
 * when it is http(s) on Arctic's own configured origin (a legacy host is mapped
 * first); otherwise the link is built from the meeting id on that origin. Nothing
 * stored is ever rendered as an `href` on its own word.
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

/** `arcticMeetingLink` for a timeline row: only a meeting Arctic filed (`payload.source` is `recall`). */
export function arcticMeetingLinkFromPayload(payload: unknown, arcticOrigin: string | null): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const p = payload as { source?: unknown; recallUrl?: unknown; recallMeetingId?: unknown };
  if (p.source !== "recall") return null;
  return arcticMeetingLink(
    {
      url: typeof p.recallUrl === "string" ? p.recallUrl : null,
      id: typeof p.recallMeetingId === "string" ? p.recallMeetingId : null,
    },
    arcticOrigin,
  );
}

/** Canonicalize product-authored metadata that can surface in the CRM UI. */
export function arcticDisplayText(value: string): string {
  return arcticDisplayUrl(value).replace(/^recall-meeting:\s*/i, "Arctic meeting: ");
}

/** The database source remains `recall`; operators see the current product name. */
export function webhookSourceLabel(source: string): string {
  if (source === "recall") return "Arctic";
  // Stored as an id; shown the way Settings → Webhooks names the endpoint.
  if (source === "corsac_activity") return "Corsac activity";
  return source;
}

/** Preserve the dedupe key in storage while presenting its current namespace. */
export function webhookKeyLabel(key: string): string {
  return key.replace(/^recall:/, "arctic:");
}

/**
 * Recursively present product-authored compatibility fields as Arctic. The
 * mapper is deliberately key-aware: a customer's prose is not rewritten just
 * because it contains an ordinary use of "recall".
 */
export function arcticDataForDisplay(value: unknown, field?: string): unknown {
  if (Array.isArray(value)) return value.map((child) => arcticDataForDisplay(child, field));
  // A Date is `typeof "object"` but has no enumerable own keys, so the generic
  // object branch below would rewrite it to `{}` (Object.fromEntries of an empty
  // Object.entries) — which is exactly why every timestamp came back `{}` over
  // MCP. Return it untouched so JSON.stringify serialises it as an ISO 8601
  // string (Date.prototype.toJSON).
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

/** Render the webhook debug payload without changing the stored JSONB. */
export function webhookPayloadForDisplay(value: unknown): unknown {
  return arcticDataForDisplay(value);
}
