/**
 * Settings, Fennec (an admin's): whether the pair is set, who manages the client spaces Fennec's events
 * make (`fennec_settings`, 0022), and what has come across so far. The pair itself is the operator's
 * (`LIBRARY_FENNEC_SECRET`, with `FENNEC_ORIGIN` or an apex), never shown here beyond its origin; whether
 * Fennec keeps its client documents here is Fennec's own setting, changed in Fennec.
 */
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { fennecPeer } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { audit, fennecCompanies, fennecDocuments, fennecSettings, spaces, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { Viewer } from "@/lib/spaces/access";
import { companyType } from "@/lib/spaces/types";
import { AMBIGUOUS, companiesWithoutSpace, defaultManager } from "./client-spaces";

export interface FennecConnectionView {
  /** Fennec's origin while the pair is set, else null. */
  origin: string | null;
  /** The person an admin chose, if any; else null, and `manager` is the oldest active admin. */
  chosenId: string | null;
  manager: { id: string; name: string } | null;
  /** Everyone who may manage a space Fennec's events make: the organisation's active people. */
  people: Array<{ id: string; name: string; email: string }>;
  /** The space type linked to Fennec companies (0043), whose spaces Fennec's events make; null while none is. */
  companyType: { key: string; singular: string; plural: string } | null;
  linkedSpaces: number;
  /** Companies Fennec has named that have no space in that type yet: what linking it offers to make (`makeSpacesForNamedCompanies`). */
  companiesWithoutSpace: number;
  documentsMoved: number;
  /** The latest companies Fennec merged away or deleted, with what Library wrote. */
  ended: Array<{ name: string; note: string }>;
  /**
   * Companies Fennec announced whose names matched more than one unlinked space, so none was made or linked
   * (`fennec.space_ambiguous`), while the company still has no space: each with the spaces it matched that are still
   * unlinked, for an admin to link the right one.
   */
  twoSpacesMatch: Array<{ companyId: string; name: string; spaces: Array<{ name: string; slug: string }> }>;
}

const ADMINS_ONLY = "Only a manager changes how Vulpes works with Fennec.";

export async function fennecConnection(db: Db, viewer: Viewer): Promise<FennecConnectionView> {
  if (viewer.role !== "admin") throw new Error(ADMINS_ONLY);
  const org = viewer.organisationId;
  const [setting] = await db.select({ chosenId: fennecSettings.defaultManagerId }).from(fennecSettings).where(eq(fennecSettings.organisationId, org));
  const [people, effective, [linked], [moved], ended] = await Promise.all([
    db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(and(eq(users.organisationId, org), eq(users.kind, "person"), isNull(users.deactivatedAt)))
      .orderBy(asc(users.name)),
    defaultManager(db, org),
    db.select({ n: count() }).from(spaces).where(and(eq(spaces.organisationId, org), isNotNull(spaces.linkedRecordId), sql`${spaces.typeId} = (select id from space_types where organisation_id = ${org} and link_app = 'fennec' and link_record_type = 'company')`)),
    db.select({ n: count() }).from(fennecDocuments).where(eq(fennecDocuments.organisationId, org)),
    db
      .select({ name: fennecCompanies.name, note: fennecCompanies.note })
      .from(fennecCompanies)
      .where(and(eq(fennecCompanies.organisationId, org), isNotNull(fennecCompanies.endedAt)))
      .orderBy(desc(fennecCompanies.endedAt))
      .limit(5),
  ]);
  const manager = effective ? (people.find((p) => p.id === effective.id) ?? null) : null;
  const type = await companyType(db, org);
  return {
    origin: fennecPeer()?.origin ?? null,
    chosenId: setting?.chosenId ?? null,
    manager: manager ? { id: manager.id, name: manager.name } : null,
    people,
    companyType: type ? { key: type.key, singular: type.singular, plural: type.plural } : null,
    linkedSpaces: linked?.n ?? 0,
    companiesWithoutSpace: (await companiesWithoutSpace(db, org)).length,
    documentsMoved: moved?.n ?? 0,
    ended: ended.map((e) => ({ name: e.name, note: e.note ?? "" })),
    twoSpacesMatch: await twoSpacesMatch(db, org),
  };
}

/** What `twoSpacesMatch` lists: the newest alert per company, for companies still without a space, Fennec's newest name. */
async function twoSpacesMatch(db: Db, org: string): Promise<FennecConnectionView["twoSpacesMatch"]> {
  const open = new Map((await companiesWithoutSpace(db, org)).map((c) => [c.companyId, c.name]));
  if (!open.size) return [];
  const alerts = await db
    .select({ companyId: audit.subjectId, detail: audit.detail })
    .from(audit)
    .where(and(eq(audit.organisationId, org), eq(audit.action, AMBIGUOUS)))
    .orderBy(desc(audit.createdAt))
    .limit(200);
  const out: FennecConnectionView["twoSpacesMatch"] = [];
  const seen = new Set<string>();
  for (const a of alerts) {
    if (seen.has(a.companyId) || !open.has(a.companyId)) continue;
    seen.add(a.companyId);
    const ids = Array.isArray(a.detail.spaces) ? (a.detail.spaces as unknown[]).filter((x): x is string => typeof x === "string") : [];
    const still = ids.length ? await db.select({ name: spaces.name, slug: spaces.slug }).from(spaces).where(and(eq(spaces.organisationId, org), inArray(spaces.id, ids), isNull(spaces.linkedRecordId))).orderBy(asc(spaces.name)) : [];
    if (still.length) out.push({ companyId: a.companyId, name: open.get(a.companyId)!, spaces: still });
  }
  return out;
}

/** Who manages the spaces Fennec's events make from now on: an active person here, or null for the oldest active admin. */
export async function setDefaultManager(db: DbOrTx, viewer: Viewer, userId: string | null): Promise<void> {
  await db.transaction(async (tx) => {
    // Asked again here, of the row: a role changed since the page was drawn counts.
    const [me] = await tx.select({ role: users.role }).from(users).where(and(eq(users.id, viewer.id), eq(users.organisationId, viewer.organisationId), isNull(users.deactivatedAt)));
    if (me?.role !== "admin") throw new Error(ADMINS_ONLY);
    if (userId) {
      const [person] = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.id, userId), eq(users.organisationId, viewer.organisationId), eq(users.kind, "person"), isNull(users.deactivatedAt)));
      if (!person) throw new Error("Choose someone active here: an agent cannot be a space's only manager.");
    }
    const [before] = await tx.select({ id: fennecSettings.defaultManagerId }).from(fennecSettings).where(eq(fennecSettings.organisationId, viewer.organisationId));
    await tx
      .insert(fennecSettings)
      .values({ organisationId: viewer.organisationId, defaultManagerId: userId, updatedBy: viewer.id })
      .onConflictDoUpdate({ target: fennecSettings.organisationId, set: { defaultManagerId: userId, updatedBy: viewer.id, updatedAt: new Date() } });
    await tx.insert(audit).values({
      id: newId("aud"),
      organisationId: viewer.organisationId,
      actorId: viewer.id,
      action: "fennec.default_manager_set",
      subjectKind: "organisation",
      subjectId: viewer.organisationId,
      detail: { before: before?.id ?? null, after: userId },
    });
  });
}
