/**
 * Answers saved from Ask (design §13.2). "Save as a page" makes an ordinary doc (lib/ask/save.ts), so a
 * later question may find it and cite it like any page the asker can open. Ask does, and **marks it**: the passage
 * the model is sent says it is an answer saved from Ask, and the citation the reader sees says so too, so an answer
 * an AI wrote is never taken for a person's page.
 *
 * The mark is a fact no later edit can unmake: a page is a saved answer when its **first version** was the save's,
 * on channel `editor` with the save's note. Versions are immutable, and nothing else writes a first version so (a page
 * made on screen starts empty with no note, a live session's cut is never a first version, an import or an MCP write
 * is on its own channel), and an archive keeps a version's channel and note, so the mark survives an export and an
 * import. Ask's log (`ask_answers.saved_page_id`) is not used: it is kept only `LIBRARY_ASK_LOG_DAYS`.
 */
import { and, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { versions } from "@/lib/db/schema";

/** The note on a saved answer's first version. */
export const SAVED_FROM_ASK_NOTE = "Saved from Ask";

/** Which of these pages began as an answer saved from Ask. */
export async function savedAnswers(db: DbOrTx, organisationId: string, pageIds: readonly string[]): Promise<Set<string>> {
  if (!pageIds.length) return new Set();
  const rows = await db
    .select({ pageId: versions.pageId })
    .from(versions)
    .where(
      and(
        eq(versions.organisationId, organisationId),
        inArray(versions.pageId, [...new Set(pageIds)]),
        eq(versions.number, 1),
        eq(versions.channel, "editor"),
        eq(versions.note, SAVED_FROM_ASK_NOTE),
      ),
    );
  return new Set(rows.map((r) => r.pageId));
}
