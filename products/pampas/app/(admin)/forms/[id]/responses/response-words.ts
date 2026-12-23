import type { IconName } from "@/packages/brand/react/icons";
import type { ChipTone } from "@/packages/brand/react/controls";
import { isRetrying } from "@/lib/destinations/words";

/** Why the anti-spam signals flagged a response, in plain words (spec §9). */
const REASON_WORDS: Record<string, string> = {
  honeypot: "the hidden trap field was filled",
  fill_time: "submitted faster than the minimum fill time",
  disposable_email: "a disposable email domain",
};

export const reasonWords = (reasons: readonly string[]) => reasons.map((reason) => REASON_WORDS[reason] ?? reason);

interface StateMark {
  label: string;
  tone: ChipTone;
  icon: IconName;
}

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
  fennec: "Customers",
  growth: "Marketing",
  growth_survey: "Marketing survey",
};

/** A delivery's state, the same on a response and on the Destinations page. `dead` has stopped trying; `failed` is retried unless its reason is final. */
export function deliveryState({ status, lastError }: { status: string; lastError: string | null }): StateMark {
  switch (status) {
    case "delivered": return { label: "Delivered", tone: "success", icon: "circle-check" };
    case "failed":
      return isRetrying({ status, lastError })
        ? { label: "Retrying", tone: "warning", icon: "refresh-cw" }
        : { label: "Not sent", tone: "danger", icon: "x-circle" };
    case "dead": return { label: "Failed", tone: "danger", icon: "x-circle" };
    case "cancelled": return { label: "Not sent", tone: "quiet", icon: "ban" };
    default: return { label: "Sending", tone: "info", icon: "clock" };
  }
}

const answerDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });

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
