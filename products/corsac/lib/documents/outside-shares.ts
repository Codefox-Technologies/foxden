import { and, desc, eq, gt, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { OutsideShare, OutsideShareOutcome, OutsideSharesRead, OutsideShareStop } from "@codefox/shared/contracts/outside-shares.ts";
import { recordAdminEvent } from "@/lib/auth/agents";
import type { Db } from "@/lib/db/client";
import { documents, recipients, users } from "@/lib/db/schema";
import { InvalidStateError } from "./errors";
import { voidDocument } from "./service";

/**
 * No signing token and no link token is selected, and how many people hold links is said, never who. A private
 * document is listed with no title and no page, since Admin's Owner may not open it; they can still stop it.
 */
export async function readOutsideShares(dbx: Db, limit: number, now = new Date()): Promise<OutsideSharesRead> {
  const live = and(eq(documents.kind, "document"), isNull(documents.deletedAt));
  const base = {
    id: documents.id,
    title: documents.title,
    private: sql<boolean>`${documents.visibility} = 'private'`,
    by: users.name,
    sentAt: documents.sentAt,
    createdAt: documents.createdAt,
    expiresAt: documents.expiresAt,
    linkExpiresAt: documents.linkExpiresAt,
    people: sql<number>`(select count(*)::int from ${recipients} where ${recipients.documentId} = ${documents.id} and ${recipients.signingToken} is not null)`,
    lastOpenedAt: sql<Date | null>`(select max(${recipients.openedAt}) from ${recipients} where ${recipients.documentId} = ${documents.id})`.mapWith((value: string | null) => (value ? new Date(value) : null)),
    total: sql<number>`count(*) over ()::int`,
  };
  const pending = and(live, isNotNull(documents.sentAt), isNull(documents.completedAt), isNull(documents.declinedAt), isNull(documents.voidedAt), or(isNull(documents.expiresAt), gt(documents.expiresAt, now)));
  const linked = and(live, isNotNull(documents.linkToken), or(isNull(documents.linkExpiresAt), gt(documents.linkExpiresAt, now)));
  const [requests, links] = await Promise.all([
    dbx.select(base).from(documents).leftJoin(users, eq(users.id, documents.ownerId)).where(pending).orderBy(desc(documents.sentAt), desc(documents.id)).limit(limit),
    dbx.select(base).from(documents).leftJoin(users, eq(users.id, documents.ownerId)).where(linked).orderBy(desc(documents.createdAt), desc(documents.id)).limit(limit),
  ]);
  const shown = (row: (typeof requests)[number]) => ({ title: row.private ? null : row.title.slice(0, 300), sharedBy: row.by, manage: row.private ? null : `/documents/${row.id}` });
  const entries: OutsideShare[] = [
    ...requests.map((row): OutsideShare => ({ id: row.id, kind: "signature_request", ...shown(row), people: row.people, since: row.sentAt?.toISOString() ?? null, until: row.expiresAt?.toISOString() ?? null, lastOpenedAt: row.lastOpenedAt?.toISOString() ?? null })),
    // When a view link was made is not kept, so it says nothing: the document's own date would be wrong.
    ...links.map((row): OutsideShare => ({ id: row.id, kind: "page_link", ...shown(row), people: null, since: null, until: row.linkExpiresAt?.toISOString() ?? null })),
  ];
  return { entries: entries.slice(0, limit), total: (requests[0]?.total ?? 0) + (links[0]?.total ?? 0) };
}

/**
 * A request is voided as its owner would void it, recorded in the evidence chain under the Owner's name, and
 * the people asked are told by email. Both acts are also written to `admin_events`, as the Owner's Corsac
 * account when they have one, else as Admin's.
 */
export async function stopOutsideShare(dbx: Db, stop: OutsideShareStop): Promise<OutsideShareOutcome> {
  if (stop.kind !== "signature_request" && stop.kind !== "page_link") return "refused";
  const [actor] = await dbx.select({ id: users.id }).from(users).where(and(sql`lower(${users.email}) = ${stop.by.email}`, eq(users.kind, "person"))).limit(1);
  const log = (action: string) => recordAdminEvent(dbx, { actorUserId: actor?.id ?? null, action, subjectId: stop.id, detail: { via: "codefox-admin" } });

  if (stop.kind === "page_link") {
    const gone = await dbx.update(documents).set({ linkToken: null, linkExpiresAt: null }).where(and(eq(documents.id, stop.id), isNotNull(documents.linkToken))).returning({ id: documents.id });
    if (!gone.length) return "already";
    await log("document.link_stopped");
    return "stopped";
  }

  const [doc] = await dbx.select({ sentAt: documents.sentAt }).from(documents).where(and(eq(documents.id, stop.id), eq(documents.kind, "document"), isNull(documents.deletedAt))).limit(1);
  // A draft was never sent, so it is not shared outside and this must not void it.
  if (!doc?.sentAt) return "already";
  try {
    await voidDocument(dbx, stop.id, { reason: "Stopped from Foxden Admin", actor: { name: stop.by.name ?? undefined, email: stop.by.email, authMethod: "codefox-admin" } });
  } catch (error) {
    // Finished since the list was read: nothing is open any more.
    if (error instanceof InvalidStateError) return "already";
    throw error;
  }
  await log("document.request_stopped");
  return "stopped";
}
