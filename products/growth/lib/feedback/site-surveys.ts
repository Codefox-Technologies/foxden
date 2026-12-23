import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { actorOf, writeAudit, type Stopper } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { siteSurveys } from "@/lib/db/schema";
import { SITE_SURVEY_REFUSE } from "./words";

/**
 * The ones turned on before surveys left for Pampas keep showing until anyone turns one off here. None is added,
 * changed or turned on.
 */

export type SiteSurveyRow = typeof siteSurveys.$inferSelect;

/** The site survey, or null. */
export async function getSiteSurveyRow(dbx: DbOrTx, id: unknown): Promise<SiteSurveyRow | null> {
  if (typeof id !== "string" || !id) return null;
  const [row] = await dbx.select().from(siteSurveys).where(eq(siteSurveys.id, id)).limit(1);
  return row ?? null;
}

/** Never held. */
export async function turnOffSiteSurvey(db: Db, by: Stopper, id: string): Promise<Refused | { siteSurvey: SiteSurveyRow; changed: boolean }> {
  const current = await getSiteSurveyRow(db, id);
  if (!current || current.archivedAt) return { error: SITE_SURVEY_REFUSE.notFound };
  if (!current.onAt) return { siteSurvey: current, changed: false };
  return db.transaction(async (tx) => {
    const [row] = await tx.update(siteSurveys).set({ onAt: null, onBy: null, onFingerprint: null, updatedBy: by?.id ?? null, updatedAt: new Date() }).where(and(eq(siteSurveys.id, id), isNotNull(siteSurveys.onAt))).returning();
    if (!row) return { siteSurvey: current, changed: false };
    await writeAudit(tx, { actor: actorOf(by), action: "site_survey.turned_off", targetType: "survey", targetId: row.surveyId, meta: { site: row.siteId, site_survey: row.id } });
    return { siteSurvey: row, changed: true };
  });
}

export function payloadOf(set: Partial<SiteSurveyRow>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(set).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]));
}

/** Only a site survey of this site that is on. */
export async function siteSurveyCounts(dbx: DbOrTx, siteId: string, key: string): Promise<boolean> {
  const [row] = await dbx
    .select({ id: siteSurveys.id })
    .from(siteSurveys)
    .where(and(eq(siteSurveys.siteId, siteId), eq(siteSurveys.publicKey, key), isNull(siteSurveys.archivedAt), isNotNull(siteSurveys.onAt)))
    .limit(1);
  return row !== undefined;
}

/** In the caller's transaction. */
export async function turnOffSiteSurveysOf(tx: Tx, by: User, siteId: string): Promise<void> {
  await tx.update(siteSurveys).set({ onAt: null, onBy: null, onFingerprint: null, askedBy: null, askedAt: null, askNote: null, askFingerprint: null, updatedBy: by.id, updatedAt: new Date() }).where(and(eq(siteSurveys.siteId, siteId), isNull(siteSurveys.archivedAt)));
}

export type SiteSurveyState = "on" | "off" | "waiting" | "stopped";

const stateOf = (r: SiteSurveyRow): SiteSurveyState => (r.onAt ? "on" : r.askedAt ? "waiting" : r.stoppedReason ? "stopped" : "off");

export async function siteSurveyStates(dbx: DbOrTx, siteIds: readonly string[]): Promise<Map<string, Array<{ site_survey_id: string; survey_id: string; key: string; state: SiteSurveyState }>>> {
  const out = new Map<string, Array<{ site_survey_id: string; survey_id: string; key: string; state: SiteSurveyState }>>();
  if (!siteIds.length) return out;
  const rows = await dbx
    .select()
    .from(siteSurveys)
    .where(and(inArray(siteSurveys.siteId, [...siteIds]), isNull(siteSurveys.archivedAt)))
    .orderBy(asc(siteSurveys.position), asc(siteSurveys.createdAt));
  for (const r of rows) out.set(r.siteId, [...(out.get(r.siteId) ?? []), { site_survey_id: r.id, survey_id: r.surveyId, key: r.publicKey, state: stateOf(r) }]);
  return out;
}
