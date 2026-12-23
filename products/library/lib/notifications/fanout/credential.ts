/**
 * Told to the version's authors and the space's managers: which version, which lines and what kind of
 * value, never the value, which the event never carries.
 */
import { and, eq } from "drizzle-orm";
import { pages } from "@/lib/db/schema";
import type { DeliveryContext } from "@/lib/outbox/jobs";
import { notify } from "../notify";
import { peopleWithRight } from "../people";
import { credentialBody, credentialTitle } from "../words";

export async function fanOut(payload: Record<string, unknown>, { db }: DeliveryContext): Promise<void> {
  const organisationId = typeof payload.organisationId === "string" ? payload.organisationId : "";
  const pageId = typeof payload.pageId === "string" ? payload.pageId : "";
  const versionId = typeof payload.versionId === "string" ? payload.versionId : "";
  const version = Number(payload.version);
  const authorIds = Array.isArray(payload.authorIds) ? payload.authorIds.filter((a): a is string => typeof a === "string") : [];
  const hits = (Array.isArray(payload.hits) ? payload.hits : []).filter((h): h is { kind: string; line: number } => !!h && typeof h.kind === "string" && typeof h.line === "number");
  const [page] = await db
    .select({ title: pages.title, spaceId: pages.spaceId })
    .from(pages)
    .where(and(eq(pages.organisationId, organisationId), eq(pages.id, pageId)));
  if (!page || !versionId) return;
  const told = [...new Set([...authorIds, ...(await peopleWithRight(db, organisationId, page.spaceId, "manage"))])];
  await notify(
    db,
    told.map((userId) => ({
      organisationId,
      userId,
      kind: "credential.flagged",
      title: credentialTitle(page.title),
      body: credentialBody(version, hits),
      href: `/p/${pageId}/history`,
      pageId,
    })),
  );
}
