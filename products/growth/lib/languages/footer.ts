import { inArray } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage, MANAGE_REFUSAL } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { footerWords } from "@/lib/db/schema";
import { FOOTER_DEFAULTS, LIMITS } from "@/lib/design/document";
import { languageLabel } from "./codes";
import { readLanguages } from "./now";

/**
 * The mail footer's words in each language: why the reader gets the email and the unsubscribe link's words. The
 * company's name and postal address are never translated. A language with no row borrows the default's.
 */

export interface FooterWords {
  why: string;
  unsubscribe: string;
}

export async function ownFooterWords(dbx: DbOrTx, codes?: readonly string[]): Promise<Map<string, FooterWords>> {
  const rows = await dbx.select().from(footerWords).where(codes ? inArray(footerWords.language, [...codes]) : undefined);
  return new Map(rows.map((r) => [r.language, { why: r.why, unsubscribe: r.unsubscribeLabel }]));
}

/** Frozen with the send: each language's own or, with none, the default's. */
export async function footerWordsFor(dbx: DbOrTx, codes: readonly string[], defaultCode: string): Promise<Record<string, FooterWords>> {
  const own = await ownFooterWords(dbx, [...new Set([...codes, defaultCode])]);
  const fallback = own.get(defaultCode) ?? { why: FOOTER_DEFAULTS.why, unsubscribe: FOOTER_DEFAULTS.unsubscribe };
  return Object.fromEntries(codes.map((c) => [c, own.get(c) ?? fallback]));
}

export const FOOTER_REFUSE = {
  notOn: (code: string) => `${languageLabel(code)} is not turned on, so it has no footer words. Turn it on first.`,
  why: `Say why they get the email, in at most ${LIMITS.why} characters.`,
  unsubscribe: `Give the unsubscribe link its words, in at most ${LIMITS.unsubscribe} characters.`,
} as const;

/** A manager's. */
export async function setFooterWords(db: Db, by: User, input: { language: unknown; why: unknown; unsubscribe: unknown }): Promise<Refused | { language: string; words: FooterWords; changed: boolean }> {
  if (by.kind === "agent" || !canManage(by)) return { error: MANAGE_REFUSAL };
  const code = typeof input.language === "string" ? input.language.trim().toLowerCase() : "";
  if (!(await readLanguages(db)).on.includes(code)) return { error: FOOTER_REFUSE.notOn(code || String(input.language ?? "")) };
  const why = typeof input.why === "string" ? input.why.trim().replace(/\s+/g, " ") : "";
  const unsubscribe = typeof input.unsubscribe === "string" ? input.unsubscribe.trim().replace(/\s+/g, " ") : "";
  if (!why || why.length > LIMITS.why) return { error: FOOTER_REFUSE.why };
  if (!unsubscribe || unsubscribe.length > LIMITS.unsubscribe) return { error: FOOTER_REFUSE.unsubscribe };
  const before = (await ownFooterWords(db, [code])).get(code);
  if (before && before.why === why && before.unsubscribe === unsubscribe) return { language: code, words: before, changed: false };
  await db.transaction(async (tx) => {
    const set = { why, unsubscribeLabel: unsubscribe, updatedBy: by.id, updatedAt: new Date() };
    await tx.insert(footerWords).values({ language: code, ...set }).onConflictDoUpdate({ target: footerWords.language, set });
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "language.footer_changed", targetType: "language", targetId: code, meta: { language: code } });
  });
  return { language: code, words: { why, unsubscribe }, changed: true };
}

export async function footerWordsOf(dbx: DbOrTx, code: string): Promise<{ language: string; words: FooterWords; own: boolean }> {
  const languages = await readLanguages(dbx);
  const own = (await ownFooterWords(dbx, [code])).get(code);
  if (own) return { language: code, words: own, own: true };
  const borrowed = (await footerWordsFor(dbx, [code], languages.default))[code]!;
  return { language: code, words: borrowed, own: false };
}
