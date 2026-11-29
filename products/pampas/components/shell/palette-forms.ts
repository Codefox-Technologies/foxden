"use server";

import { desc, ilike, or } from "drizzle-orm";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { db } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";

/** Words that name a form's screen, not the form: "export contact" looks for "contact". */
// ponytail: a term of screen words alone lists the 5 latest forms, so a form literally named "Build" is found by its other words.
const SCREEN_WORDS = /\b(export|csv|download|responses?|summary|share|logic|build)\b/gi;

/**
 * The palette's Forms group: the rail's button says "Search forms", so a
 * typed name or key has to find the form, not only the three pages. A term
 * that is only screen words ("export") finds the latest forms, each offered
 * with its screens and its CSV export.
 */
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
