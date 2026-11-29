import type { SuitePin } from "@codefox/shared/contracts/suite-graph.ts";
import { asc, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { artifactRevisions } from "@/lib/db/schema";
import { timestampStatusOf, type ArtifactRevisionRow } from "@/lib/documents/queries";
import { deriveStatus, type LifecycleTimestamps } from "@/lib/lifecycle";

/**
 * The pin a Vulpes Library room adds a Corsac document by (rooms by
 * reference, phase 4): the SHA-256 of its latest sealed revision, the one
 * Library's door (`lib/library/delivery.ts`) checks every view against. Only a
 * completed document has one, and only once no timestamp revision is still to
 * come (`timestampStatusOf` is not `pending`): that revision moves the hash
 * shortly after completion, and a pin taken before it would go stale at once.
 * Corsac keeps one version of a document, so the pin names none. Answered on
 * find only; may-see never carries one.
 */
export async function documentPins(
  dbx: DbOrTx,
  docs: ReadonlyArray<LifecycleTimestamps & { id: string; testMode: boolean }>,
  now = new Date(),
): Promise<Map<string, SuitePin>> {
  const pins = new Map<string, SuitePin>();
  const completed = docs.filter((d) => deriveStatus(d, now) === "completed");
  if (completed.length === 0) return pins;
  const revisions = await dbx
    .select()
    .from(artifactRevisions)
    .where(inArray(artifactRevisions.documentId, completed.map((d) => d.id)))
    .orderBy(asc(artifactRevisions.revision));
  const byDoc = new Map<string, ArtifactRevisionRow[]>();
  for (const r of revisions) byDoc.set(r.documentId, [...(byDoc.get(r.documentId) ?? []), r]);
  for (const doc of completed) {
    const revs = byDoc.get(doc.id) ?? [];
    const latest = revs.at(-1);
    if (!latest || (await timestampStatusOf(dbx, doc, revs)) === "pending") continue;
    pins.set(doc.id, { sha256: latest.sha256 });
  }
  return pins;
}
