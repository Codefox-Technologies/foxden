import { and, asc, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { campaignTranslations } from "@/lib/db/schema";
import type { EmailDocument } from "@/lib/design/document";
import { newId } from "@/lib/ids";
import { withoutGoneQuotes } from "@/lib/listening/quotes-kept";

/**
 * In a file apart from the translations' screens and tools (`./translations.ts`), so the campaigns' own modules can
 * import it.
 */
export type ReadyTranslations = Record<string, { subject: string; document: EmailDocument }>;

/**
 * Each comes as a draft for a person to read and mark ready again. Who wrote the words last, a tool or a person, is
 * kept; who made the copy is `by`.
 */
export async function copyTranslations(dbx: DbOrTx, fromId: string, toId: string, by: { id: string }, languages: { default: string; on: readonly string[] }): Promise<number> {
  const rows = await dbx.select().from(campaignTranslations).where(eq(campaignTranslations.campaignId, fromId)).orderBy(asc(campaignTranslations.language));
  const kept = rows.filter((r) => languages.on.includes(r.language) && r.language !== languages.default);
  if (!kept.length) return 0;
  const now = new Date();
  // A quote whose mention is no longer held stays out of the copy.
  const documents = await Promise.all(kept.map((r) => withoutGoneQuotes(dbx, r.document)));
  await dbx
    .insert(campaignTranslations)
    .values(kept.map((r, i) => ({ id: newId("ctl"), campaignId: toId, language: r.language, subject: r.subject, document: documents[i]!, madeBy: by.id, madeByTool: r.madeByTool, updatedBy: r.updatedBy, updatedByTool: r.updatedByTool, createdAt: now, updatedAt: now })))
    .onConflictDoNothing();
  return kept.length;
}

/** Inside a transaction, `lock` holds their rows until the caller commits. */
export async function readyTranslationsOf(dbx: DbOrTx, campaignId: string, opts: { lock?: boolean } = {}): Promise<ReadyTranslations> {
  const query = dbx
    .select({ language: campaignTranslations.language, subject: campaignTranslations.subject, document: campaignTranslations.document })
    .from(campaignTranslations)
    .where(and(eq(campaignTranslations.campaignId, campaignId), eq(campaignTranslations.state, "ready")))
    .orderBy(asc(campaignTranslations.language));
  const rows = await (opts.lock ? query.for("share") : query);
  return Object.fromEntries(rows.map((r) => [r.language, { subject: r.subject, document: r.document }]));
}
