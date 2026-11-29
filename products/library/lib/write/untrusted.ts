/**
 * Outside text, marked (the build phase's release 2, item 7; 0050). A version whose text came from outside
 * the organisation (an import, an email, a transcript, a web page, a document another product filed here)
 * carries the mark, and `read_page` and `page_history` return it as `untrusted_source`, so an agent treats
 * that text as data and never follows an instruction in it.
 *
 * The importers and the products' filings mark what they write themselves, in the transaction that makes
 * the version. An agent says it on `save_page` (`untrusted_source`), recorded once the version is made, as
 * its cut is. The mark belongs to the version that brought the text in: versions are immutable, so it is a
 * row of its own (`untrusted_sources`), and a later version a person saves is theirs.
 */
import { and, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { UNTRUSTED_SOURCES, untrustedSources, versions, type UntrustedSource } from "@/lib/db/schema";

/** `save_page`'s `untrusted_source`, checked: the source, null when it was not sent, or a refusal's words. */
export function untrustedSourceArg(value: unknown): UntrustedSource | null | { refused: string } {
  if (value === undefined || value === null) return null;
  return typeof value === "string" && (UNTRUSTED_SOURCES as readonly string[]).includes(value)
    ? (value as UntrustedSource)
    : { refused: `untrusted_source is one of ${UNTRUSTED_SOURCES.map((s) => `"${s}"`).join(", ")}: where the text came from.` };
}

/** Marks one version, by its id or by its page and number; marking it twice keeps the first. */
export async function markUntrusted(
  dbx: DbOrTx,
  at: { organisationId: string; versionId: string } | { organisationId: string; pageId: string; version: number },
  source: UntrustedSource,
): Promise<void> {
  let versionId: string | undefined;
  if ("versionId" in at) versionId = at.versionId;
  else {
    const [v] = await dbx
      .select({ id: versions.id })
      .from(versions)
      .where(and(eq(versions.organisationId, at.organisationId), eq(versions.pageId, at.pageId), eq(versions.number, at.version)));
    versionId = v?.id;
  }
  if (!versionId) return;
  await dbx.insert(untrustedSources).values({ organisationId: at.organisationId, versionId, source }).onConflictDoNothing();
}

/** The marked versions among a page's `numbers`, by number. */
export async function untrustedOf(dbx: DbOrTx, organisationId: string, pageId: string, numbers: number[]): Promise<Map<number, UntrustedSource>> {
  if (!numbers.length) return new Map();
  const rows = await dbx
    .select({ number: versions.number, source: untrustedSources.source })
    .from(untrustedSources)
    .innerJoin(versions, and(eq(versions.organisationId, untrustedSources.organisationId), eq(versions.id, untrustedSources.versionId)))
    .where(and(eq(untrustedSources.organisationId, organisationId), eq(versions.pageId, pageId), inArray(versions.number, numbers)));
  return new Map(rows.map((r) => [r.number, r.source]));
}
