import type { IconName } from "@/packages/brand/react/icons";
import type { ChipTone } from "@/packages/brand/react/controls";

/** Why the anti-spam signals flagged a response, in plain words (spec §9). */
export const REASON_WORDS: Record<string, string> = {
  honeypot: "the hidden trap field was filled",
  fill_time: "submitted faster than the minimum fill time",
  disposable_email: "a disposable email domain",
};

export const reasonWords = (reasons: readonly string[]) => reasons.map((reason) => REASON_WORDS[reason] ?? reason);

export interface StateMark {
  label: string;
  tone: ChipTone;
  icon: IconName;
}

/**
 * A response's one state, worst first: deleted (restorable, so not act-now),
 * suspected spam (held back, needs a look), edited, or submitted.
 */
export function responseState(response: { deletedAt: Date | null; suspectedSpam: boolean; status: string }): StateMark {
  if (response.deletedAt) return { label: "Deleted", tone: "quiet", icon: "trash-2" };
  if (response.suspectedSpam) return { label: "Suspected spam", tone: "warning", icon: "shield-alert" };
  if (response.status === "edited") return { label: "Edited", tone: "info", icon: "pencil" };
  return { label: "Submitted", tone: "success", icon: "circle-check" };
}

export const DESTINATION_WORDS: Record<string, string> = {
  email_notify: "Email notification",
  auto_reply: "Auto-reply",
  webhook: "Webhook",
  fennec: "Fennec",
};

/** A delivery's state: `failed` is retried, `dead` has stopped trying. */
export function deliveryState(status: string): StateMark {
  switch (status) {
    case "delivered": return { label: "Delivered", tone: "success", icon: "circle-check" };
    case "failed": return { label: "Retrying", tone: "warning", icon: "refresh-cw" };
    case "dead": return { label: "Failed", tone: "danger", icon: "x-circle" };
    case "cancelled": return { label: "Cancelled", tone: "quiet", icon: "ban" };
    default: return { label: "Sending", tone: "info", icon: "clock" };
  }
}

/** "2 delivered, 1 retrying": the deliveries in one line, in the order of their states' first appearance. */
export function deliverySummary(statuses: readonly string[]): string {
  if (statuses.length === 0) return "Nothing sent";
  const counts = new Map<string, number>();
  for (const status of statuses) {
    const label = deliveryState(status).label.toLowerCase();
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].map(([label, n]) => `${n} ${label}`).join(", ");
}

const answerDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });

/**
 * An answer's stored text as a reader wants it: a date in words, a scale
 * point out of its top ("0 / 10"), and an email, phone or web address as
 * something to click. Anything else is the text as given.
 */
export function answerDisplay(field: { type: string; scale?: { max: number } } | undefined, text: string): { text: string; href?: string } {
  switch (field?.type) {
    case "date": {
      const at = new Date(`${text}T00:00:00Z`);
      return /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(at.getTime()) ? { text: answerDate.format(at) } : { text };
    }
    case "rating":
    case "opinion_scale":
      return field.scale ? { text: `${text} / ${field.scale.max}` } : { text };
    case "email":
      return { text, href: `mailto:${text}` };
    case "phone":
      return { text, href: `tel:${text.replace(/[^\d+]/g, "")}` };
    case "url":
      return /^https?:\/\//i.test(text) ? { text, href: text } : { text };
    default:
      return { text };
  }
}

/** Who sent a response, the same on the list and on the response: the recipient, the verified email, or the email it typed. */
export function respondentName(r: { recipientEmail: string | null; verifiedEmail: string | null }, given?: string): string | undefined {
  return r.recipientEmail ?? r.verifiedEmail ?? given ?? undefined;
}
