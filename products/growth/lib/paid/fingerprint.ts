import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { stable } from "@/lib/campaigns/fingerprint";
import type { DbOrTx } from "@/lib/db/client";
import { segments, type AdsRule, type AudienceKind, type ReleasedAudience } from "@/lib/db/schema";
import { adsReach } from "./permission";
import { currentQuestion } from "./question";

/**
 * What a person looked at before they started an audience or released its new rules. The permission rule and the
 * settings that narrow it are in it, so a change of who may be sent leaves a waiting release stale. A start, a
 * release or an ask with another fingerprint is refused with nothing sent.
 */
export const CHANGED_SINCE_LOOKED = "This audience changed since you looked at it. Look again before you start it.";

/** The same parts the fingerprint holds. Inside a transaction, `lock` holds the segment. */
export async function releasable(dbx: DbOrTx, a: { segmentId: string; kind: AudienceKind; accountIds: readonly string[]; sendNames: boolean }, opts: { lock?: boolean } = {}): Promise<ReleasedAudience | null> {
  const q = dbx.select({ id: segments.id, kind: segments.kind, rules: segments.rules, frozenFrom: segments.frozenFrom }).from(segments).where(eq(segments.id, a.segmentId)).limit(1);
  const [seg] = await (opts.lock ? q.for("share") : q);
  if (!seg) return null;
  const [reach, question] = await Promise.all([adsReach(dbx, "audiences"), currentQuestion(dbx)]);
  return {
    segment: { id: seg.id, kind: seg.kind, rules: seg.kind === "frozen" ? null : seg.rules, frozenFrom: seg.frozenFrom },
    kind: a.kind,
    accountIds: [...a.accountIds].sort(),
    sendNames: a.sendNames,
    rule: reach.rule as AdsRule,
    namedOnly: reach.namedOnly,
    leaveOutEea: reach.leaveOutEea,
    questionVersion: question.version,
  };
}

export const fingerprintOf = (r: ReleasedAudience): string => createHash("sha256").update(stable(r)).digest("hex").slice(0, 32);
