/**
 * A space for a call's company, where an admin switched `makeSpaces` on.
 * - Made through `ensureClientSpace`, under the company's lock, so two calls at once make one space,
 * managed by a person, never the brain's agent.
 * - Checked with `brainFiling` before it commits: where the agent could not file, nothing is made or
 * linked.
 * - Once per company, ever, and never over a person's unlink (the append-only `space.linked` audit row).
 * At most {@link SPACES_PER_DAY} a day per organisation.
 * - Not undone by `revert_ai_session`; it is audited (`brain.space_made`).
 */
import { and, count, desc, eq, gt, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { audit, fennecCompanies, spaces } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { AMBIGUOUS, defaultManager, ensureClientSpace, lockCompany, NoManagerError, startClientSpace } from "@/lib/integrations/fennec/client-spaces";
import type { Viewer } from "@/lib/spaces/access";
import { tailedSlug } from "@/lib/spaces/slug";
import { companyType } from "@/lib/spaces/types";
import { namedIdentity } from "../identity";
import type { BrainWords } from "../settings";
import { brainFiling, brainViewer, type BrainFiling, type BrainFilingRefusal } from "./may-file";

export const SPACES_PER_DAY = 50;

export type CompanySpaceRefusal =
  | "no-type"
  | "ambiguous"
  | "ended"
  | "unlinked-since"
  | "person-unlinked"
  | "space-cap"
  | "no-manager"
  | `new-space-${BrainFilingRefusal}`
  | BrainFilingRefusal;

/**
 * No later try lifts these on its own, so a shared call goes to the space for calls with no company rather
 * than waiting to be forgotten. The other refusals wait for their next try or an admin's fix.
 */
export const LASTING_REFUSALS: ReadonlySet<CompanySpaceRefusal> = new Set(["no-type", "ambiguous", "ended", "unlinked-since", "person-unlinked"]);

export type CompanySpace = { ok: true; spaceId: string; made: boolean } | { ok: false; why: CompanySpaceRefusal; spaceId?: string };

class Refused extends Error {
  constructor(
    readonly why: CompanySpaceRefusal,
    readonly spaceId?: string,
    readonly ambiguous?: { name: string; spaces: string[] },
  ) {
    super(why);
  }
}

/** Whether a person ever unlinked a space from this company, or linked it to another record (lib/spaces/link.ts's audit). */
async function personUnlinked(db: DbOrTx, organisationId: string, companyId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: audit.id })
    .from(audit)
    .where(and(eq(audit.organisationId, organisationId), eq(audit.action, "space.linked"), sql`${audit.detail} ->> 'from' = ${companyId}`))
    .limit(1);
  return !!row;
}

/**
 * `ensureClientSpace` writes this alert in the transaction this rolls back, so it is written again here,
 * once per set of spaces.
 */
async function sayAmbiguous(db: Db, organisationId: string, companyId: string, found: { name: string; spaces: string[] }): Promise<void> {
  const [last] = await db
    .select({ detail: audit.detail })
    .from(audit)
    .where(and(eq(audit.organisationId, organisationId), eq(audit.action, AMBIGUOUS), eq(audit.subjectId, companyId)))
    .orderBy(desc(audit.createdAt))
    .limit(1);
  const ids = [...found.spaces].sort();
  const before = Array.isArray(last?.detail.spaces) ? (last.detail.spaces as string[]).slice().sort() : null;
  if (before && before.join(",") === ids.join(",")) return;
  await db.insert(audit).values({ id: newId("aud"), organisationId, actorId: null, action: AMBIGUOUS, subjectKind: "fennec_company", subjectId: companyId, detail: { companyId, name: found.name, spaces: ids } });
}

const linkedTo = async (db: DbOrTx, organisationId: string, typeId: string, companyId: string) =>
  (await db.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, organisationId), eq(spaces.typeId, typeId), eq(spaces.linkedRecordId, companyId))))[0]?.id ?? null;

/** Commits on its own; the caller files after. */
export async function spaceForCompany(db: Db, organisationId: string, company: { id: string; name: string }, agent: Viewer, meetingId: string, now: Date): Promise<CompanySpace> {
  let made: string | null = null;
  try {
    const got = await db.transaction(async (tx): Promise<CompanySpace> => {
      await lockCompany(tx, organisationId, company.id);
      // Linked a moment ago (another call, a Fennec event, a person): that one, as it is.
      const type = await companyType(tx, organisationId);
      const linked = type ? await linkedTo(tx, organisationId, type.id, company.id) : null;
      if (linked) return { ok: true, spaceId: linked, made: false };
      // A person took a space away from this company: never one again from a call, whoever made it.
      if (await personUnlinked(tx, organisationId, company.id)) return { ok: false, why: "person-unlinked" };
      // Given one once: none ever again.
      const [heard] = await tx.select({ at: fennecCompanies.brainSpaceAt }).from(fennecCompanies).where(and(eq(fennecCompanies.organisationId, organisationId), eq(fennecCompanies.companyId, company.id)));
      if (heard?.at) return { ok: false, why: "unlinked-since" };
      const [today] = await tx
        .select({ n: count() })
        .from(fennecCompanies)
        .where(and(eq(fennecCompanies.organisationId, organisationId), gt(fennecCompanies.brainSpaceAt, new Date(now.getTime() - 86_400_000))));
      if (Number(today?.n ?? 0) >= SPACES_PER_DAY) return { ok: false, why: "space-cap" };
      let ensured;
      try {
        ensured = await ensureClientSpace(tx, organisationId, company, now);
      } catch (err) {
        if (err instanceof NoManagerError) throw new Refused("no-manager");
        throw err;
      }
      if (ensured.outcome === "ignored") throw new Refused(ensured.unlinked ? "no-type" : ensured.ambiguous ? "ambiguous" : "ended", undefined, ensured.ambiguous ? { name: company.name, spaces: ensured.ambiguous } : undefined);
      // Made or linked a moment ago by another call, a Fennec event or a person: theirs, as it is.
      if (ensured.outcome === "exists") return { ok: true, spaceId: ensured.spaceId!, made: false };
      const spaceId = ensured.spaceId!;
      const how = await brainFiling(tx, agent, spaceId);
      if (how !== "version" && how !== "proposal") throw new Refused(ensured.outcome === "created" ? `new-space-${how}` : how, ensured.outcome === "created" ? undefined : spaceId);
      await tx.update(fennecCompanies).set({ brainSpaceAt: now, updatedAt: now }).where(and(eq(fennecCompanies.organisationId, organisationId), eq(fennecCompanies.companyId, company.id)));
      await tx.insert(audit).values({ id: newId("aud"), organisationId, actorId: agent.id, action: "brain.space_made", subjectKind: "space", subjectId: spaceId, detail: { companyId: company.id, outcome: ensured.outcome, meetingId, filing: how } });
      if (ensured.outcome === "created") made = spaceId;
      return { ok: true, spaceId, made: ensured.outcome === "created" };
    });
    if (made) await startClientSpace(db, made);
    return got;
  } catch (err) {
    // Rolled back: nothing made, linked or heard.
    if (!(err instanceof Refused)) throw err;
    if (err.ambiguous) await sayAmbiguous(db, organisationId, company.id, err.ambiguous);
    return { ok: false, why: err.why, ...(err.spaceId ? { spaceId: err.spaceId } : {}) };
  }
}

/**
 * The same `brainFiling` on a space made in a savepoint and rolled back, so the switch's check is the
 * filing's own rule. `no-type` with no type linked.
 */
async function newSpaceFiling(db: DbOrTx, organisationId: string, agent: Viewer): Promise<BrainFiling | "no-type"> {
  const type = await companyType(db, organisationId);
  if (!type) return "no-type";
  const trial = Symbol("trial");
  let how: BrainFiling = "narrowed";
  try {
    await db.transaction(async (sp) => {
      const id = newId("spc");
      await sp.insert(spaces).values({ id, organisationId, kind: "shared", typeId: type.id, slug: await tailedSlug(sp, organisationId, "brain-trial"), name: type.singular, visibility: type.defaultVisibility, createdBy: null, createdChannel: "fennec" });
      how = await brainFiling(sp, agent, id);
      throw trial;
    });
  } catch (err) {
    if (err !== trial) throw err;
  }
  return how;
}

/** Null when it can. With no agent named yet, only that a type is linked. */
export async function makeSpacesProblem(db: DbOrTx, organisationId: string, words: BrainWords): Promise<{ why: string; fix: string; who: "admins" } | null> {
  const agent = await namedIdentity(db, organisationId);
  const how = agent ? await newSpaceFiling(db, organisationId, brainViewer(organisationId, agent.userId)) : (await companyType(db, organisationId)) ? "version" : "no-type";
  return makeSpacesRefusal(how, words);
}

/** Why switching `makeSpaces` on cannot work now, in words, or null: no type linked, or a new space the brain could not file in. */
function makeSpacesRefusal(how: BrainFiling | "no-type", words: BrainWords): { why: string; fix: string; who: "admins" } | null {
  if (how === "version" || how === "proposal") return null;
  if (how === "no-type") return { why: "No space type here is linked to Fennec companies, so no space can be made for one.", fix: "A manager links a space type to Fennec companies (Settings, Space types).", who: "admins" };
  if (how === "narrowed") return { why: `A new ${words.space} starts so that only some people can open it, and the brain's agent is not one of them, so it could file nothing there.`, fix: `A manager lets everyone in the organisation open a new ${words.space} (Settings, Space types, "A new one starts").`, who: "admins" };
  if (how === "read-only") return { why: `The type of a ${words.space} lets AI only read there, so the brain could file nothing in a new one.`, fix: "A manager lets agents suggest or write in that space type (Settings, Space types).", who: "admins" };
  return { why: `The brain's agent could read a new ${words.space} but neither write nor suggest there.`, fix: "A manager lets agents write in that space type (Settings, Space types).", who: "admins" };
}

/** It says who will read the notes of a call filed there. Never less than what happens. */
export async function makeSpacesWords(db: DbOrTx, organisationId: string, words: BrainWords): Promise<string> {
  const type = await companyType(db, organisationId);
  if (!type) return "No space type here is linked to Fennec companies, so no space can be made for one: a manager links one (Settings, Space types) first.";
  const manager = await defaultManager(db, organisationId);
  const who = manager?.chosen ? "the person chosen under Settings, Connections" : "the organisation's oldest active manager (or the person a manager chooses under Settings, Connections)";
  const readers =
    type.defaultVisibility === "org"
      ? "everyone in the organisation can open it, so the notes, decisions and action items of every call filed there can be read by everyone in the organisation"
      : `only ${type.defaultVisibility === "admins" ? "managers and its members" : "its members"} can open it, and the brain's agent is not one of them, so it could file nothing there: no space is made, and the call waits, saying so (an admin changes how a new one starts under Settings, Space types)`;
  return (
    `When Fennec files someone on a call under a company that has no ${words.space} here, the brain makes one for that company (or links the one ${words.space} already named like it), linked to it, once: it never makes a second for the same company. ` +
    `It is made as Fennec's own are: managed by ${who}, started from the type's template, at most ${SPACES_PER_DAY} a day. ` +
    `It starts as a new ${words.space} does: ${readers}. ` +
    "With every call matched to a company, that includes calls some people could not open in Arctic. " +
    `Never for a company whose space a person unlinked. A space made, and a call page moved into it from the space for calls with no company (only a page the brain alone wrote, that nobody commented on, proposed a change to, shared or touched), are audited and are not undone by undoing the brain's run. ` +
    `Off, such a call waits for a ${words.space} to be made or linked (or goes to the space for calls with no company), and is forgotten after its days.`
  );
}
