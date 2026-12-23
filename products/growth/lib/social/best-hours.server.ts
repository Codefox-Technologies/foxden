import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { postTargets } from "@/lib/db/schema";
import { NETWORKS } from "./networks";
import type { NetworkId } from "./networks/types";
import type { Sample } from "./best-hours";

const PER_ACCOUNT = 200;

/** Only posts whose figures were read at least a week after they went. Nothing is read from a network here. */
export async function bestHourSamples(dbx: DbOrTx, accountIds: readonly string[]): Promise<Record<string, Sample[]>> {
  const out: Record<string, Sample[]> = Object.fromEntries(accountIds.map((id) => [id, []]));
  await Promise.all(
    accountIds.map(async (id) => {
      const rows = await dbx
        .select({ at: postTargets.publishedAt, network: postTargets.network, figures: postTargets.figures })
        .from(postTargets)
        .where(
          and(
            eq(postTargets.accountId, id),
            eq(postTargets.state, "published"),
            isNotNull(postTargets.publishedAt),
            isNotNull(postTargets.figures),
            sql`${postTargets.figuresReadAt} >= ${postTargets.publishedAt} + interval '7 days' - interval '1 hour'`,
          ),
        )
        .orderBy(desc(postTargets.publishedAt))
        .limit(PER_ACCOUNT);
      for (const r of rows) {
        const by = NETWORKS[r.network as NetworkId].limits.bestBy;
        const value = by ? r.figures?.[by] : undefined;
        if (typeof value === "number") out[id]!.push({ at: r.at!.toISOString(), value });
      }
    }),
  );
  return out;
}
