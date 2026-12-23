// Free-form text may be sent only within 24 hours of the customer's last message to this number. Outside it only
// a template Meta approved in advance may go out, so a reply is refused in the inbox rather than queued for Meta
// to refuse later.

/** 24 hours, from Meta's documented customer-service window. */
export const WHATSAPP_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * A margin, because the decision and the send are not the same instant: a reply queued at 23 h 59 m would be refused
 * by Meta by the time the outbox reached it.
 */
export const WHATSAPP_WINDOW_MARGIN_MS = 5 * 60 * 1000;

type WhatsAppWindow =
  | { open: true; closesInMs: number }
  | { open: false; reason: "never_wrote" | "expired"; expiredForMs: number };

export function whatsAppWindow(openedAt: Date | string | null | undefined, now: number = Date.now()): WhatsAppWindow {
  if (!openedAt) return { open: false, reason: "never_wrote", expiredForMs: 0 };
  const at = openedAt instanceof Date ? openedAt.getTime() : Date.parse(openedAt);
  if (!Number.isFinite(at)) return { open: false, reason: "never_wrote", expiredForMs: 0 };
  const closesAt = at + WHATSAPP_WINDOW_MS;
  const usableUntil = closesAt - WHATSAPP_WINDOW_MARGIN_MS;
  if (now >= usableUntil) return { open: false, reason: "expired", expiredForMs: Math.max(0, now - closesAt) };
  return { open: true, closesInMs: closesAt - now };
}
