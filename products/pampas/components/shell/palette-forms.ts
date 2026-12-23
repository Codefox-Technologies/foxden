"use server";

import { desc, ilike, or } from "drizzle-orm";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { db } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";
import { findResponsesByPerson } from "@/lib/responses/search";

/** Words that name a form's screen, not the form: "export contact" looks for "contact". */
// ponytail: a term of screen words alone lists the 5 latest forms, so a form literally named "Build" is found by its other words.
const SCREEN_WORDS = /\b(export|csv|download|responses?|summary|share|logic|build)\b/gi;

export async function searchPaletteForms(term: string): Promise<{ id: string; name: string; key: string }[]> {
  await requirePageUser();
  if (!term.trim()) return [];
  const query = term.replace(SCREEN_WORDS, " ").trim();
  const pattern = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return db
    .select({ id: forms.id, name: forms.name, key: forms.key })
    .from(forms)
    .where(query ? or(ilike(forms.name, pattern), ilike(forms.key, pattern)) : undefined)
    .orderBy(desc(forms.updatedAt))
    .limit(query ? 8 : 5);
}

/** The label is who it is from, never an answer's text. */
export async function searchPaletteResponses(term: string): Promise<{ id: string; formId: string; formName: string; from: string | null; submittedAt: string | null }[]> {
  await requirePageUser();
  return (await findResponsesByPerson(term, 5)).map((hit) => ({
    id: hit.id,
    formId: hit.formId,
    formName: hit.formName,
    from: hit.recipient?.name || hit.verifiedEmail || hit.recipient?.email || null,
    submittedAt: hit.submittedAt?.toISOString() ?? null,
  }));
}
