import type { Refusal, RefusalReason, UnlistedKind } from "@codefox/shared/contracts/do-not-contact.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import type { Difference, Medium, NotRead } from "@/modules/do-not-contact/gather";
import { productName } from "@/lib/workspace-products";

/** The Do not contact page's words for what a product answered. */

export const MEDIUM_WORDS: Record<Medium, string> = { email: "Email", phone: "Calls", whatsapp: "WhatsApp" };

export const NOT_READ_WORDS: Record<NotRead, string> = {
  not_installed: "Not installed on this server.",
  not_connected: "Not connected to Admin.",
  too_old: "Update it, then its list can be read.",
  no_answer: "It did not answer. Try again in a minute.",
};

/** What the refusal stops, with whom it is for when that is not everybody here. */
export function stopsWords({ channels, scope }: Pick<Refusal, "channels" | "scope">): string {
  const what = channels.includes("email.marketing") && channels.includes("email.direct") ? "All email"
    : channels.includes("email.marketing") ? "Marketing email"
    : channels.includes("email.direct") ? "One-to-one email"
    : channels.includes("whatsapp") ? "WhatsApp"
    : channels.includes("phone") ? "All calls" : "Sales calls";
  if (scope.kind === "company") return what;
  return `${what}, only for ${scope.name ? `${scope.kind === "client" ? "" : `the ${scope.kind} `}${scope.name}` : `one ${scope.kind}`}`;
}

const REASON_WORDS: Record<RefusalReason, string> = {
  asked: "They asked",
  read_by_ai: "AI read their reply as a no",
  unverified: "A stop nobody confirmed was theirs",
  complained: "They marked it as spam",
  bounced: "The address bounced",
  vendor: "Flagged by a data provider",
  registry: "On a do-not-call registry",
  import: "Came with an import",
  colleague: "Added by a colleague",
  unknown: "No reason kept",
};

const nameOf = (id: string) => (SUITE_APPS.some((app) => app.id === id) ? productName(id as AppId) : "another app");

/** Why, and where it came from: "They asked, recorded by Ada", "Copied from Fennec". */
export function whyWords({ reason, from, recordedBy }: Pick<Refusal, "reason" | "from" | "recordedBy">): string {
  const source = from ? `copied from ${nameOf(from)}` : recordedBy ? `recorded by ${recordedBy}` : null;
  if (reason === "unknown" && from) return `Copied from ${nameOf(from)}`;
  return source ? `${REASON_WORDS[reason]}, ${source}` : REASON_WORDS[reason];
}

export function differsWords({ app, how }: Difference): string {
  const name = productName(app);
  return how === "allowed" ? `Allowed again in ${name}` : how === "part" ? `Only partly in ${name}` : `Not in ${name}`;
}

export function unlistedWords(app: AppId, kind: UnlistedKind, count: number): string {
  const n = count.toLocaleString("en-GB");
  const one = count === 1;
  if (kind === "topics") return `${n} ${one ? "unsubscribe" : "unsubscribes"} from a single mailing topic`;
  if (kind === "no_address") return `${n} marked ${one ? "person" : "people"} with no number or email of their own`;
  if (kind === "companies") return `${n} ${one ? "company" : "companies"} left out of outreach because they asked`;
  if (app === "fennec") return `${n} deleted ${one ? "person" : "people"} who unsubscribed from email, kept as a code that can be checked but not listed`;
  return `${n} erased ${one ? "person" : "people"} who said no to ads or tracking, kept as a code that can be checked but not listed`;
}
