import { eq, sql } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/write";
import { companyName } from "@/lib/company/name";
import type { DbOrTx } from "@/lib/db/client";
import { adQuestionVersions, adSettings, type AdsNamed } from "@/lib/db/schema";

/**
 * Every yes keeps the words it was given to and the platforms they named. The words are versioned: a change makes a
 * new version, and existing yeses stand.
 */

export const NAMED_BY: Readonly<Record<AdsNamed, RegExp>> = {
  google_ads: /\bgoogle\b/i,
  meta_ads: /\b(facebook|instagram|meta)\b/i,
  linkedin_ads: /\blinkedin\b/i,
  microsoft_ads: /\b(bing|microsoft)\b/i,
};
export const ALL_NAMED = Object.keys(NAMED_BY) as AdsNamed[];

export const NAMED_WORDS: Readonly<Record<AdsNamed, string>> = {
  google_ads: "Google",
  meta_ads: "Meta (Facebook and Instagram)",
  linkedin_ads: "LinkedIn",
  microsoft_ads: "Microsoft (Bing)",
};

export const QUESTION_MAX = 500;

export const defaultQuestion = (company: string): string =>
  `${company} may use my email address to show me its ads on Google, Facebook, Instagram, LinkedIn and Bing, or to leave me out of them, and to count which ads brought me here.`;

export const namedIn = (words: string): AdsNamed[] => ALL_NAMED.filter((n) => NAMED_BY[n].test(words));

export interface Question {
  version: number;
  words: string;
  named: AdsNamed[];
  isDefault: boolean;
}

export async function currentQuestion(dbx: DbOrTx): Promise<Question> {
  const [row] = await dbx.select({ question: adSettings.question, version: adSettings.questionVersion }).from(adSettings).where(eq(adSettings.id, "default")).limit(1);
  const own = row?.question?.trim() || null;
  const words = own ?? defaultQuestion(await companyName(dbx));
  return { version: row?.version ?? 1, words, named: namedIn(words), isDefault: own === null };
}

/**
 * A version always reads back as it was shown: its words never change once kept (a later company rename leaves them
 * as they were).
 */
export async function keepVersion(dbx: DbOrTx, q: Pick<Question, "version" | "words" | "named">): Promise<void> {
  await dbx.insert(adQuestionVersions).values({ version: q.version, words: q.words, named: q.named }).onConflictDoNothing();
}

/**
 * Its version is kept as it is shown, so a yes reads back the words the person saw, though the question changes
 * before they press. The default words after a company rename become a version of their own; a rename never changes
 * which platforms they name.
 */
export async function drawnQuestion(dbx: DbOrTx): Promise<Question> {
  const q = await currentQuestion(dbx);
  const kept = await questionOfVersion(dbx, q.version);
  if (!kept) {
    await keepVersion(dbx, q);
    return q;
  }
  if (kept.words === q.words) return q;
  await dbx.insert(adSettings).values({ id: "default" }).onConflictDoNothing();
  const [bumped] = await dbx.update(adSettings).set({ questionVersion: sql`${adSettings.questionVersion} + 1` }).where(eq(adSettings.id, "default")).returning({ version: adSettings.questionVersion });
  const next = { ...q, version: bumped?.version ?? q.version + 1 };
  await keepVersion(dbx, next);
  await writeAudit(dbx, { actor: { type: "system" }, action: "paid.question_changed", targetType: "settings", meta: { version: next.version, because: "company_name" } });
  return next;
}

/** A version's words as they were kept, or null for a version never shown to anyone. */
export async function questionOfVersion(dbx: DbOrTx, version: number): Promise<{ words: string; named: AdsNamed[] } | null> {
  const [row] = await dbx.select({ words: adQuestionVersions.words, named: adQuestionVersions.named }).from(adQuestionVersions).where(eq(adQuestionVersions.version, version)).limit(1);
  return row ?? null;
}
