import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { siteSurveys, sites, surveys } from "@/lib/db/schema";

/**
 * Each survey made before Pampas took over questions keeps asking where it already asks, and can be turned off. No
 * new one is made.
 */

export type SurveyRow = typeof surveys.$inferSelect;

export async function getSurveyRow(dbx: DbOrTx, id: string): Promise<SurveyRow | null> {
  const [row] = await dbx.select().from(surveys).where(eq(surveys.id, id)).limit(1);
  return row ?? null;
}

export const liveSurveyLinks = (dbx: DbOrTx): Promise<Array<{ id: string; name: string }>> =>
  dbx.select({ id: surveys.id, name: surveys.name }).from(surveys).where(and(isNotNull(surveys.linkOnAt), isNull(surveys.archivedAt))).orderBy(asc(surveys.name));

export const liveSiteSurveys = (dbx: DbOrTx, siteId?: string): Promise<Array<{ id: string; name: string; surveyId: string; siteId: string; site: string }>> =>
  dbx
    .select({ id: siteSurveys.id, name: surveys.name, surveyId: surveys.id, siteId: sites.id, site: sites.name })
    .from(siteSurveys)
    .innerJoin(surveys, eq(surveys.id, siteSurveys.surveyId))
    .innerJoin(sites, eq(sites.id, siteSurveys.siteId))
    .where(and(isNotNull(siteSurveys.onAt), isNull(siteSurveys.archivedAt), siteId ? eq(siteSurveys.siteId, siteId) : sql`true`))
    .orderBy(asc(sites.name), asc(siteSurveys.position));
