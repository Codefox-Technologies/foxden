import { eq } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { adPermissionEvents, adPermissions, contacts, type AdsAnswer } from "@/lib/db/schema";
import { recordAdsPermission } from "./permission";
import { drawnQuestion, questionOfVersion } from "./question";

/**
 * The page's token is the credential: a link that does not verify reaches none of this. A yes keeps the words as they
 * were shown, by the version the page was drawn with.
 */

export interface AdsPreference {
  words: string;
  version: number;
  answer: AdsAnswer | null;
}

export async function adsPreferenceOf(dbx: DbOrTx, contactId: string): Promise<AdsPreference> {
  const q = await drawnQuestion(dbx);
  const [row] = await dbx
    .select({ answer: adPermissions.answer, evidence: adPermissionEvents.evidence })
    .from(adPermissions)
    .innerJoin(adPermissionEvents, eq(adPermissionEvents.id, adPermissions.eventId))
    .where(eq(adPermissions.contactId, contactId))
    .limit(1);
  // A yes is shown as chosen only beside the words it was given to: beside other words, nothing is chosen.
  const answer = row?.answer === "yes" ? (Number(row.evidence.words_version) === q.version ? "yes" : null) : (row?.answer ?? null);
  return { words: q.words, version: q.version, answer };
}

/**
 * Only when the person changed it from what the page showed (`shown`): a page saved for a topic posts its ads answer
 * back unchanged, and that records nothing.
 */
export async function saveAdsPreference(db: Db, contactId: string, input: { answer: unknown; shown?: unknown; version: unknown; campaignId?: string }): Promise<boolean> {
  const answer = input.answer === "yes" || input.answer === "no" ? input.answer : null;
  if (!answer) return false;
  if (answer === input.shown) return false;
  return db.transaction(async (tx) => {
    const [c] = await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, contactId)).limit(1);
    if (!c) return false;
    const shown = Number(input.version);
    // The words the page showed: the version it was drawn with, kept as it was drawn. A version never shown records no
    // yes (a no needs no words).
    const kept = Number.isInteger(shown) ? await questionOfVersion(tx, shown) : null;
    if (answer === "yes" && !kept) return false;
    const q = { version: shown, words: kept?.words ?? "", named: kept?.named ?? [] };
    const evidence = { via: "preferences", ...(input.campaignId ? { campaign_id: input.campaignId } : {}), ...(answer === "yes" ? { words: q.words, words_version: q.version } : {}) };
    const done = await recordAdsPermission(tx, [{ contactId: c.id, answer, source: "preferences", named: answer === "yes" ? q.named : [], evidence }]);
    return done.length > 0;
  });
}
