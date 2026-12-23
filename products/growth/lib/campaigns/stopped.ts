import { and, desc, eq, ne } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { campaigns } from "@/lib/db/schema";
import { countsOf } from "./counts";
import { onlyCampaigns } from "./only";
import { progressLine } from "./words";

const STOPPED = {
  bounces: "too many addresses do not take mail",
  complaints: "too many people marked it as spam",
  provider: "the mail service refused to take more",
  domain: "the sending domain stopped passing its checks",
  mail_off: "no mail service is set up any more",
  blocked: "it could not start at its time",
} as const;

export async function stoppedByThemselves(dbx: DbOrTx) {
  const rows = await dbx
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.state, "paused"), ne(campaigns.pauseReason, "person"), onlyCampaigns()))
    .orderBy(desc(campaigns.pausedAt))
    .limit(5);
  if (!rows.length) return [];
  return rows.map((c) => {
    const counts = countsOf(c.counts);
    const reached = c.frozen ? `, ${progressLine(counts.handed, counts.total - counts.skipped)}` : "";
    return { id: c.id, name: c.name, words: `${reached}: ${STOPPED[c.pauseReason as keyof typeof STOPPED]}.` };
  });
}
