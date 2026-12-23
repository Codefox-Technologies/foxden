import { and, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { togetherSettings } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { proposalChanges, proposals } from "@/lib/db/schema";

export async function removeClosedText(db: DbOrTx, days: number | null = togetherSettings().closedProposalDays, now: Date = new Date()): Promise<number> {
  if (days === null) return 0;
  const before = new Date(now.getTime() - days * 86_400_000);
  return db.transaction(async (tx) => {
    const gone = await tx
      .update(proposals)
      .set({ markdown: null, note: null, textRemovedAt: sql`now()` })
      .where(and(ne(proposals.status, "open"), isNull(proposals.textRemovedAt), lt(proposals.decidedAt, before)))
      .returning({ id: proposals.id });
    if (gone.length) {
      await tx
        .update(proposalChanges)
        .set({ baseMarkdown: null, proposedMarkdown: null, preview: null })
        .where(inArray(proposalChanges.proposalId, gone.map((g) => g.id)));
    }
    return gone.length;
  });
}
