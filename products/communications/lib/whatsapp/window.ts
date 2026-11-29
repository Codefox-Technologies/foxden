// Meta's customer-service window.
//
// Free-form text may be sent only within 24 hours of the customer's last message to this number. Outside it, only a
// template Meta has approved in advance may go out. This product has no approved templates, so outside the window
// there is nothing it may send at all — and the honest thing is to say so in the inbox rather than to queue a reply
// that Meta will refuse hours later.
//
// Pure, so the rule is a table of cases rather than something learned from a rejected send.

/** 24 hours, from Meta's documented customer-service window. */
export const WHATSAPP_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * A margin, because the decision and the send are not the same instant. A reply queued at 23 h 59 m would be
 * accepted here and refused by Meta by the time the outbox reached it; refusing a little early is a message the
 * operator can still rescue, where a refusal from Meta arrives after they have stopped looking.
 */
export const WHATSAPP_WINDOW_MARGIN_MS = 5 * 60 * 1000;

export type WhatsAppWindow =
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

/** What the inbox tells a staff member about a conversation they cannot currently answer over WhatsApp. */
export function whatsAppWindowWords(window: WhatsAppWindow): string | null {
  if (window.open) return null;
  return window.reason === "never_wrote"
    ? "WhatsApp will not accept a message to this contact: they have not written from WhatsApp."
    : "WhatsApp only accepts a reply within 24 hours of the customer's last message, and that has passed. They need to write again before a reply can be sent.";
}
