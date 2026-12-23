/**
 * Fennec's companies as spaces: the type linked to Fennec companies holds one space per company
 * (`linked_record_id`). With no type linked, an event is answered `ignored` and the name kept, so linking
 * a type later can offer the spaces.
 * - A company gets the space linked to it, else the one unlinked space whose name reads the same, else a
 * new one, managed by the chosen person or the oldest active admin.
 * - When two or more unlinked spaces match, none is made or linked, and a `fennec.space_ambiguous` audit
 * row names them for an admin.
 * - A rename changes the space's name, never its slug. `fennec_companies` keeps the newest name, so a late
 * event never puts an older one back.
 * - A merge or a deletion only unlinks; the space stays.
 * Every event is one transaction with its seen id, so a resent one changes nothing, and holds the
 * company's advisory lock.
 */
import { formatDate } from "@codefox/shared/format";
import type { FennecCompany, FennecCompanyEvent, LibraryCompanyAnswer } from "@codefox/shared/contracts/library-fennec.ts";
import { violatedConstraint } from "@codefox/shared/http/action.ts";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { Db, Tx } from "@/lib/db/client";
import { audit, fennecCompanies, fennecEventsSeen, fennecSettings, spaceMembers, spaces, users } from "@/lib/db/schema";
import { closeDoor, mergeDoor } from "@/lib/door/people";
import { newId } from "@/lib/ids";
import { startSpace } from "@/lib/templates/starting";
import { readableSpace, type Viewer } from "@/lib/spaces/access";
import { linkedRecordChanged } from "@/lib/spaces/logo";
import { companyType, linkWaitingType, type SpaceType } from "@/lib/spaces/types";
import { slugify, tailedSlug } from "@/lib/spaces/slug";
import { MAX_SPACE_NAME } from "@/lib/spaces/write";
import { lockAccounts } from "./accounts";

/** No active person to manage a new space for a company: nobody picked under Settings, Connections, and no active admin. */
export class NoManagerError extends Error {
  constructor() {
    super("No active person here can manage a new space for a Fennec company.");
  }
}

const spaceName = (name: string) => name.replace(/\s+/g, " ").trim().slice(0, MAX_SPACE_NAME);

/** A name as matching reads it: accents, case, spacing and punctuation aside ("ACME, Inc." is "acme inc"). */
const nameKey = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** The day in UTC: the day Fennec sent it. */
const dayOf = (at: Date) => formatDate(at, { timeZone: "UTC" });

/** Takes this company's link for the rest of the transaction. */
export async function lockCompany(tx: Tx, organisationId: string, companyId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`fennec:company:${organisationId}:${companyId}`}))`);
}

/** The active person an admin chose, else the organisation's oldest active admin, else nobody. */
export async function defaultManager(db: Db | Tx, organisationId: string): Promise<{ id: string; chosen: boolean } | null> {
  const [chosen] = await db
    .select({ id: users.id })
    .from(fennecSettings)
    .innerJoin(users, and(eq(users.organisationId, fennecSettings.organisationId), eq(users.id, fennecSettings.defaultManagerId)))
    .where(and(eq(fennecSettings.organisationId, organisationId), eq(users.kind, "person"), isNull(users.deactivatedAt)));
  if (chosen) return { id: chosen.id, chosen: true };
  const [admin] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.organisationId, organisationId), eq(users.kind, "person"), eq(users.role, "admin"), isNull(users.deactivatedAt)))
    .orderBy(asc(users.createdAt), asc(users.id))
    .limit(1);
  return admin ? { id: admin.id, chosen: false } : null;
}

interface Heard {
  name: string;
  newest: boolean;
  /** When Fennec merged the company away or deleted it, if it has. */
  endedAt: Date | null;
}

/** The company's name as this event sent it, kept only when it is newer than what Library heard before. */
async function hear(tx: Tx, organisationId: string, company: FennecCompany, at: Date): Promise<Heard> {
  const written = (await tx.execute(sql`
    INSERT INTO fennec_companies (organisation_id, company_id, name, named_at) VALUES (${organisationId}, ${company.id}, ${company.name}, ${at.toISOString()}::timestamptz)
    ON CONFLICT (organisation_id, company_id) DO UPDATE SET name = EXCLUDED.name, named_at = EXCLUDED.named_at, updated_at = now()
      WHERE fennec_companies.named_at < EXCLUDED.named_at
    RETURNING company_id`)) as unknown as unknown[];
  const [row] = await tx
    .select({ name: fennecCompanies.name, endedAt: fennecCompanies.endedAt })
    .from(fennecCompanies)
    .where(and(eq(fennecCompanies.organisationId, organisationId), eq(fennecCompanies.companyId, company.id)));
  return { name: row!.name, newest: written.length > 0, endedAt: row!.endedAt };
}

async function linkedSpace(tx: Tx, organisationId: string, type: SpaceType, companyId: string) {
  const [row] = await tx
    .select({ id: spaces.id, name: spaces.name })
    .from(spaces)
    .where(and(eq(spaces.organisationId, organisationId), eq(spaces.typeId, type.id), eq(spaces.linkedRecordId, companyId)));
  return row ?? null;
}

async function relabel(tx: Tx, space: { id: string; name: string }, heard: Heard): Promise<boolean> {
  const name = spaceName(heard.name);
  if (!heard.newest || !name || space.name === name) return false;
  await tx.update(spaces).set({ name }).where(eq(spaces.id, space.id));
  return true;
}

export type EnsureOutcome = "created" | "adopted" | "exists" | "ignored";

export const AMBIGUOUS = "fennec.space_ambiguous";

/**
 * In the caller's transaction, under the company's lock. `ignored` when Fennec ended the company after
 * this event was sent (a merge that overtook it), and when no space type is linked (`unlinked: true`).
 */
export async function ensureClientSpace(tx: Tx, organisationId: string, company: FennecCompany, at: Date): Promise<{ outcome: EnsureOutcome; spaceId: string | null; unlinked?: true; ambiguous?: string[] }> {
  await lockAccounts(tx, organisationId);
  await lockCompany(tx, organisationId, company.id);
  const heard = await hear(tx, organisationId, company, at);
  // Fennec has paired: a Clients type a fresh install made waiting for it is linked now.
  await linkWaitingType(tx, organisationId);
  const type = await companyType(tx, organisationId);
  if (!type) return { outcome: "ignored", spaceId: null, unlinked: true };
  const linked = await linkedSpace(tx, organisationId, type, company.id);
  if (linked) {
    await relabel(tx, linked, heard);
    return { outcome: "exists", spaceId: linked.id };
  }
  if (heard.endedAt && at.getTime() <= heard.endedAt.getTime()) return { outcome: "ignored", spaceId: null };

  // A space of the type nobody has linked, named as this company is or as one of its aliases: made by hand before
  // Fennec said, or by the client import.
  const unlinked = await tx
    .select({ id: spaces.id, name: spaces.name })
    .from(spaces)
    // Never an archived or deleted one (0094): a space put away is not taken up again by a name.
    .where(and(eq(spaces.organisationId, organisationId), eq(spaces.typeId, type.id), isNull(spaces.linkedRecordId), isNull(spaces.archivedAt), isNull(spaces.deletedAt)));
  const names = new Set([heard.name, ...(company.aliases ?? [])].map(nameKey).filter(Boolean));
  const named = unlinked.filter((s) => names.has(nameKey(s.name)));
  if (named.length > 1) {
    // Which one is the company's is a person's call: nothing is made or linked, and Settings, Connections says so.
    await tx.insert(audit).values({ id: newId("aud"), organisationId, actorId: null, action: AMBIGUOUS, subjectKind: "fennec_company", subjectId: company.id, detail: { companyId: company.id, name: heard.name, spaces: named.map((s) => s.id) } });
    return { outcome: "ignored", spaceId: null, ambiguous: named.map((s) => s.id) };
  }
  if (named.length === 1) {
    const adopted = named[0]!;
    await tx.update(spaces).set({ linkedRecordId: company.id }).where(eq(spaces.id, adopted.id));
    await linkedRecordChanged(tx, organisationId, adopted.id);
    await tx.insert(audit).values({ id: newId("aud"), organisationId, actorId: null, action: "fennec.space_adopted", subjectKind: "space", subjectId: adopted.id, detail: { companyId: company.id } });
    return { outcome: "adopted", spaceId: adopted.id };
  }

  const manager = await defaultManager(tx, organisationId);
  if (!manager) throw new NoManagerError();
  const name = spaceName(heard.name) || type.singular;
  const id = newId("spc");
  try {
    // A savepoint: a person naming the same company in a space of their own at this moment wins, and this links nothing twice.
    await tx.transaction(async (sp) => {
      await sp.insert(spaces).values({ id, organisationId, kind: "shared", typeId: type.id, slug: await tailedSlug(sp, organisationId, slugify(name)), name, visibility: type.defaultVisibility, createdBy: null, createdChannel: "fennec", linkedRecordId: company.id });
      await sp.insert(spaceMembers).values({ organisationId, spaceId: id, userId: manager.id, spaceRight: "manage" });
    });
  } catch (err) {
    if (violatedConstraint(err) !== "spaces_linked_record_idx") throw err;
    const raced = await linkedSpace(tx, organisationId, type, company.id);
    return { outcome: "exists", spaceId: raced!.id };
  }
  await linkedRecordChanged(tx, organisationId, id);
  await tx.insert(audit).values({ id: newId("aud"), organisationId, actorId: null, action: "fennec.space_created", subjectKind: "space", subjectId: id, detail: { companyId: company.id, managerId: manager.id } });
  return { outcome: "created", spaceId: id };
}

/** Unlinks the company's space, if it has one, and writes why on the company's row. */
async function end(tx: Tx, organisationId: string, company: FennecCompany, at: Date, note: string, detail: Record<string, unknown>): Promise<LibraryCompanyAnswer> {
  await lockCompany(tx, organisationId, company.id);
  await tx.execute(sql`
    INSERT INTO fennec_companies (organisation_id, company_id, name, named_at, ended_at, note) VALUES (${organisationId}, ${company.id}, ${company.name}, ${at.toISOString()}::timestamptz, ${at.toISOString()}::timestamptz, ${note})
    ON CONFLICT (organisation_id, company_id) DO UPDATE SET ended_at = EXCLUDED.ended_at, note = EXCLUDED.note, updated_at = now()`);
  const type = await companyType(tx, organisationId);
  const linked = type ? await linkedSpace(tx, organisationId, type, company.id) : null;
  if (!linked) return { outcome: "ignored" };
  await lockAccounts(tx, organisationId);
  await tx.update(spaces).set({ linkedRecordId: null }).where(eq(spaces.id, linked.id));
  await linkedRecordChanged(tx, organisationId, linked.id);
  await tx.insert(audit).values({ id: newId("aud"), organisationId, actorId: null, action: "fennec.space_unlinked", subjectKind: "space", subjectId: linked.id, reason: note, detail: { companyId: company.id, ...detail } });
  return { outcome: "unlinked" };
}

/** One company event, answered with what Library did. Throws `NoManagerError` when a space was due and nobody can manage it. */
export async function receiveCompanyEvent(db: Db, event: FennecCompanyEvent): Promise<LibraryCompanyAnswer> {
  const org = event.orgId;
  const at = new Date(event.emittedAt);
  let made: string | null = null;
  const answer = await db.transaction(async (tx): Promise<LibraryCompanyAnswer> => {
    const seen = await tx.insert(fennecEventsSeen).values({ organisationId: org, eventId: event.id, type: event.type }).onConflictDoNothing().returning({ id: fennecEventsSeen.eventId });
    if (!seen.length) return { outcome: "duplicate" as const };
    switch (event.type) {
      case "fennec.company.created": {
        const ensured = await ensureClientSpace(tx, org, event.company, at);
        if (ensured.outcome === "created") made = ensured.spaceId;
        return { outcome: ensured.outcome };
      }
      case "fennec.company.renamed": {
        await lockCompany(tx, org, event.company.id);
        const heard = await hear(tx, org, event.company, at);
        const type = await companyType(tx, org);
        const linked = type ? await linkedSpace(tx, org, type, event.company.id) : null;
        if (!linked) return { outcome: "ignored" as const };
        return { outcome: (await relabel(tx, linked, heard)) ? ("renamed" as const) : ("exists" as const) };
      }
      case "fennec.company.merged":
        await mergeDoor(tx, org, event.company.id, event.into, at);
        return end(tx, org, event.company, at, `Merged into ${event.into.name} in Fennec on ${dayOf(at)}.`, { into: event.into.id });
      case "fennec.company.deleted":
        await closeDoor(tx, org, event.company.id, at);
        return end(tx, org, event.company, at, `Deleted in Fennec on ${dayOf(at)}.`, {});
    }
  });
  if (made) await startClientSpace(db, made);
  return answer;
}

/**
 * Once the space is committed, as the person managing it. A copy that fails is logged, never the event's
 * failure.
 */
export async function startClientSpace(db: Db, spaceId: string): Promise<void> {
  const started = await startSpace(spaceId, undefined, { db });
  if (started?.refused) console.warn(`[fennec] space ${spaceId}: ${started.refused}`);
}

/** The slug of the company's space, when the viewer can read it; null when there is none or they cannot (one answer). */
export async function readableClientSpace(db: Db | Tx, viewer: Viewer, companyId: string): Promise<string | null> {
  const type = await companyType(db, viewer.organisationId);
  if (!type) return null;
  const [row] = await db
    .select({ slug: spaces.slug })
    .from(spaces)
    .where(and(eq(spaces.typeId, type.id), eq(spaces.linkedRecordId, companyId), readableSpace(viewer)));
  return row?.slug ?? null;
}

/**
 * Fennec sends a company's `created` once, so one answered `ignored` while no type was linked is offered
 * here. Empty while no type is linked.
 */
export async function companiesWithoutSpace(db: Db | Tx, organisationId: string): Promise<Array<{ companyId: string; name: string }>> {
  const type = await companyType(db, organisationId);
  if (!type) return [];
  const rows = (await db.execute(sql`
    SELECT c.company_id, c.name FROM fennec_companies c
    WHERE c.organisation_id = ${organisationId} AND c.ended_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM spaces s WHERE s.organisation_id = c.organisation_id AND s.type_id = ${type.id} AND s.linked_record_id = c.company_id)
    ORDER BY c.name, c.company_id`)) as unknown as Array<{ company_id: string; name: string }>;
  return rows.map((r) => ({ companyId: r.company_id, name: r.name }));
}

/**
 * Made or adopted as each one's `created` event would have, each under its company's lock. Answers what
 * each came to.
 */
export async function makeSpacesForNamedCompanies(db: Db, viewer: Viewer): Promise<Array<{ companyId: string; outcome: EnsureOutcome }>> {
  const [me] = await db.select({ role: users.role }).from(users).where(and(eq(users.id, viewer.id), eq(users.organisationId, viewer.organisationId), eq(users.kind, "person"), isNull(users.deactivatedAt)));
  if (me?.role !== "admin") throw new Error("Only a manager makes spaces for Fennec's companies.");
  const out: Array<{ companyId: string; outcome: EnsureOutcome }> = [];
  for (const c of await companiesWithoutSpace(db, viewer.organisationId)) {
    const done = await db.transaction(async (tx) => {
      const [row] = await tx.select({ namedAt: fennecCompanies.namedAt }).from(fennecCompanies).where(and(eq(fennecCompanies.organisationId, viewer.organisationId), eq(fennecCompanies.companyId, c.companyId)));
      return ensureClientSpace(tx, viewer.organisationId, { id: c.companyId, name: c.name }, row!.namedAt);
    });
    if (done.outcome === "created" && done.spaceId) await startClientSpace(db, done.spaceId);
    out.push({ companyId: c.companyId, outcome: done.outcome });
  }
  if (out.length) await db.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action: "fennec.spaces_backfilled", subjectKind: "organisation", subjectId: viewer.organisationId, detail: { companies: out } });
  return out;
}
