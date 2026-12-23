import { eq } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { actorOf, writeAudit, type Stopper } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { surveys } from "@/lib/db/schema";
import type { SurveyRow } from "./surveys";
import { SURVEY_REFUSE } from "./words";

/** One that is on keeps working until turned off here; none is opened any more. */

/** Its key is kept. Never held. */
export async function turnOffSurveyLink(db: Db, by: Stopper, id: string): Promise<Refused | { survey: SurveyRow; changed: boolean }> {
  return db.transaction(async (tx): Promise<Refused | { survey: SurveyRow; changed: boolean }> => {
    const [s] = await tx.select().from(surveys).where(eq(surveys.id, id)).for("update").limit(1);
    if (!s) return { error: SURVEY_REFUSE.notFound };
    if (!s.linkOnAt) return { survey: s, changed: false };
    const [row] = await tx.update(surveys).set({ linkOnAt: null, linkOnBy: null }).where(eq(surveys.id, id)).returning();
    await writeAudit(tx, { actor: actorOf(by), action: "survey_link.turned_off", targetType: "survey", targetId: id });
    return { survey: row!, changed: true };
  });
}
