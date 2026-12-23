import type { Db } from "@/lib/db/client";
import { readFennec } from "./mirror";
import { isFresh, linked, linkState } from "./state";
import { waitReason } from "./words";

/**
 * While the link is on, a campaign begins only on a picture of who unsubscribed in Fennec that is less than a minute
 * old (`FENNEC_FRESH_MS`); else Growth reads Fennec once more, and when it cannot, the send is held and tried each
 * minute. Each recipient is still checked for mailability as their message is handed over.
 */
export async function readBeforeSend(db: Db, now: () => Date = () => new Date()): Promise<{ go: true } | { go: false; reason: string }> {
  if (!linked()) return { go: true };
  if (isFresh(await linkState(db), now())) return { go: true };
  const read = await readFennec(db, { maxPages: 20, budgetMs: 10_000, now });
  if (read.state === "off") return { go: true };
  if (read.fresh) return { go: true };
  const state = await linkState(db);
  return { go: false, reason: waitReason(state, read.state === "trouble" ? { state: "trouble", why: read.why } : { state: "behind" }) };
}
