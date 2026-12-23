import { and, desc, eq, gte } from "drizzle-orm";
import {
  CAPE_FOLLOW_UPS_MAX,
} from "@codefox/shared/contracts/contact-lookup.ts";
import { callFollowUps } from "@codefox/shared/suite/app-messages.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { env, features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { calls } from "@/db/schema";

/**
 * A missed Cape call waits in Cape's Follow-ups, and Fennec raises no task of its own for it
 * (`processCloudtalkCall`). Asked of Cape as the page is drawn; nothing is kept here. `unknown` is a call
 * Cape did not answer for: it is still shown, because no task here says it.
 */
export type CapeWaiting = {
  callId: string;
  at: Date;
  state: "open" | "claimed" | "unknown";
  takenBy: string | null;
};

const WINDOW_DAYS = 7;
/** Longer than this and the calls are shown without Cape's word. */
const READ_TIMEOUT_MS = 2_500;

type Options = { fetchImpl?: typeof fetch; now?: Date };

/** Still waiting in Cape, newest first. Empty while Cape is not linked. */
export async function capeCallsWaiting(
  db: DbOrTx,
  subject: { contactId: string } | { dealId: string },
  opts: Options = {},
): Promise<CapeWaiting[]> {
  if (!features.capeLink()) return [];
  const since = new Date((opts.now ?? new Date()).getTime() - WINDOW_DAYS * 86_400_000);
  const missed = await db
    .select({ callId: calls.providerCallId, at: calls.startedAt })
    .from(calls)
    .where(
      and(
        eq(calls.provider, "cape"),
        eq(calls.direction, "inbound"),
        eq(calls.connected, false),
        gte(calls.startedAt, since),
        "dealId" in subject ? eq(calls.dealId, subject.dealId) : eq(calls.contactId, subject.contactId),
      ),
    )
    .orderBy(desc(calls.startedAt))
    .limit(CAPE_FOLLOW_UPS_MAX);
  if (missed.length === 0) return [];

  const result = await askPeer(callFollowUps, { callIds: missed.map((m) => m.callId) }, {
    from: "fennec",
    to: "cape",
    peer: { origin: env().CAPE_ORIGIN!, secret: env().CAPE_FENNEC_SECRET! },
    timeoutMs: READ_TIMEOUT_MS,
    fetchImpl: opts.fetchImpl,
  });
  if (!result.ok) return missed.map((m) => ({ ...m, state: "unknown" as const, takenBy: null }));
  const said = new Map(result.data.items.map((item) => [item.callId, item]));
  return missed.flatMap((m): CapeWaiting[] => {
    const item = said.get(m.callId);
    // Cape has no item for it: answered after all, or not a linked client's.
    if (!item || item.state === "done") return [];
    return [{ ...m, state: item.state, takenBy: item.takenBy }];
  });
}

export function capeCallUrl(callId: string): string | null {
  const origin = env().CAPE_ORIGIN;
  return origin ? `${origin.replace(/\/+$/, "")}/calls/${encodeURIComponent(callId)}` : null;
}

export function capeFollowUpsUrl(): string | null {
  const origin = env().CAPE_ORIGIN;
  return origin ? `${origin.replace(/\/+$/, "")}/worklist?tab=missed` : null;
}
