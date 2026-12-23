import { isRefused } from "@/lib/access/manage";
import { getDb } from "@/lib/db/client";
import { dealsState, readFennecDealsNow } from "@/lib/revenue/deals";
import { answer, refuse, type Tool } from "./kit";

/** Reading reaches Fennec, another product: open world. */
const READ_NOW = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

const readFennecDealsTool: Tool = {
  def: {
    name: "read_fennec_deals",
    title: "Read Fennec's deals now",
    description:
      "Ask for a read of Fennec's deals now, for a manager, as Settings, Connections's Read now does (they are read every ten " +
      "minutes anyway while Fennec is linked). Returns what was read, the deals and won deals kept, and the trouble when " +
      "Fennec did not answer.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ_NOW,
  },
  handler: async (ctx) => {
    const done = await readFennecDealsNow(getDb(), ctx.user);
    if (isRefused(done)) return refuse(done.error);
    const state = await dealsState(getDb());
    return answer({ state: done.state, read: done.read, deals: state.deals, won: state.won, read_at: state.readAt?.toISOString() ?? null, trouble: state.trouble });
  },
};

export const revenueDealTools: readonly Tool[] = [readFennecDealsTool];
