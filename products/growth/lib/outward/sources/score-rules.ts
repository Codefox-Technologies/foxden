import { eq } from "drizzle-orm";
import { canManage } from "@/lib/auth/require";
import { scoreModels, users } from "@/lib/db/schema";
import { modelLine } from "@/lib/scoring/words";
import type { OutwardSource, WaitingItem } from "../types";

/** A version changes who a live journey starts for. A manager decides, bound to the draft they saw. */
export const scoreRulesSource: OutwardSource = {
  kind: "score_rules",
  async waiting(dbx, viewer) {
    const [row] = await dbx
      .select({ draft: scoreModels, askerName: users.name, askerKind: users.kind })
      .from(scoreModels)
      .leftJoin(users, eq(users.id, scoreModels.askedBy))
      .where(eq(scoreModels.state, "draft"))
      .limit(1);
    if (!row?.draft.askedAt) return [];
    const d = row.draft;
    const rescore = d.rescoreDays ? `scoring the last ${d.rescoreDays} days` : "from now on";
    const item: WaitingItem = {
      kind: "score_rules",
      id: d.id,
      title: `Score rules, version ${d.version}`,
      detail: modelLine(d.model),
      href: "/scores",
      asks: `Publish version ${d.version}`,
      askedBy: d.askedBy ? { id: d.askedBy, name: row.askerName ?? "An agent", agent: row.askerKind === "agent" } : null,
      askedAt: d.askedAt!,
      askedFor: null,
      note: d.askNote,
      where: `Every person's score, ${rescore}`,
      decide: viewer.kind !== "agent" && canManage(viewer),
    };
    return [item];
  },
};
