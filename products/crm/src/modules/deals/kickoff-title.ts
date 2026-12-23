import { businessDateString } from "@/common/business-days";
import type { deals } from "@/db/schema";

type Deal = typeof deals.$inferSelect;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * "15 Sep", on the business calendar. The month is spelled here because `Intl`'s en-GB short month is
 * "Sep" or "Sept" depending on the runtime's ICU.
 */
function short(at: Date): string {
  const [, month, day] = businessDateString(at).split("-");
  return `${Number(day)} ${MONTHS[Number(month) - 1]}`;
}

/**
 * Both dates are in the title because the task lists do not show the body. The paper is named as its kind
 * is (`closingPaperName`).
 */
export function kickoffTitle(deal: Pick<Deal, "title" | "sowSignedAt" | "wonAt" | "agreedStartAt" | "pulseDiscoveryChannelId">, paper: string): string {
  const when = deal.sowSignedAt ? `${paper} signed ${short(deal.sowSignedAt)}` : deal.wonAt ? `Won ${short(deal.wonAt)}` : null;
  const start = deal.agreedStartAt ? `agreed start ${short(deal.agreedStartAt)}` : null;
  const facts = [when, start].filter(Boolean).join(", ");
  return [`Kickoff: ${deal.title}.`, facts ? `${facts[0]!.toUpperCase()}${facts.slice(1)}.` : null, deal.pulseDiscoveryChannelId ? "Open the Pulse channel." : null]
    .filter(Boolean)
    .join(" ");
}
