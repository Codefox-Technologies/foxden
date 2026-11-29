/**
 * A space for a call's company (H3b). Where an admin switched call
 * notes' `makeSpaces` on, a call whose people Fennec files under a company with no space here gives that company one,
 * so the call is filed there rather than waiting (and being forgotten) for want of a space.
 *
 * - **Made by Library, the way Fennec's own spaces are.** Through `ensureClientSpace`, the one function Fennec's
 *   `created` event and an admin's "make a space for each company" run: under the company's lock, the space already
 *   linked to it, else the one unlinked space of the linked type named like it, else a new one of that type, on its
 *   default visibility, managed by the person chosen under Settings, Fennec (or the oldest active admin: a person,
 *   never the brain's agent), started from the type's template. So two calls for one company at once make one space,
 *   and the unique link (`spaces_linked_record_idx`) holds behind the lock.
 * - **Only where the brain can file.** The new (or adopted) space is checked with `brainFiling` (./may-file.ts) in the
 *   transaction that makes it, before it commits; where the agent could neither write nor suggest there, nothing is
 *   made or linked and the call waits, saying why.
 * - **Once per company, ever** (`fennec_companies.brain_space_at`, 0083): a space a person later unlinks is never made
 *   again by a call; a person links one instead. **Never over a person's unlink** either: a company whose space a
 *   person ever unlinked (or linked to another record), whoever made that space, is given none (the `space.linked`
 *   audit row, append-only, so an unlink from before this release counts too). And at most {@link SPACES_PER_DAY} in
 *   a day per organisation: past calls loaded at once wait their turn rather than making a hundred spaces in a minute.
 * - **Not undone by `revert_ai_session`**: a space made is audited (`brain.space_made`) and stays.
 *
 * Nothing here runs unless the option is on, an admin's (a person's) choice, off on a fresh install and an upgraded
 * one alike.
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

/** The most spaces the brain gives companies in one day, per organisation. */
export const SPACES_PER_DAY = 50;

/** Why no space was given: none can be made, or the brain could not file in the one it would make (or link). */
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
 * The refusals no later try lifts on its own: a call shared with the organisation goes to the space for calls with no
 * company, as it would with `makeSpaces` off, rather than waiting to be forgotten. The others (the day's bound, a new
 * space the brain could not file in, nobody to manage it) wait, saying why, for their next try or an admin's fix.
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
 * Two or more spaces named like the company (H3b): `ensureClientSpace` writes the alert Settings, Fennec shows in the
 * transaction this rolls back, so it is written again here, once per set of spaces, for the admin to link one.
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

/**
 * The company's space, made (or the one named like it linked) where it has none, for the call `meetingId`, as `agent`
 * (the brain's identity) will file there. Commits on its own; the caller files after.
 */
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
 * How the brain would file in a new space of the type linked to Fennec companies, as one would be made now: the same
 * `brainFiling` on a space made in a savepoint and rolled back, so the switch's check is the filing's own rule.
 * `no-type` with no type linked.
 */
export async function newSpaceFiling(db: DbOrTx, organisationId: string, agent: Viewer): Promise<BrainFiling | "no-type"> {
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

/**
 * Why switching `makeSpaces` on cannot work now, or null: Settings, Brain's check and a setup file's, one rule. With no
 * agent named yet, only that a type is linked (the agent is checked when it is named and files).
 */
export async function makeSpacesProblem(db: DbOrTx, organisationId: string, words: BrainWords): Promise<{ why: string; fix: string; who: "admins" } | null> {
  const agent = await namedIdentity(db, organisationId);
  const how = agent ? await newSpaceFiling(db, organisationId, brainViewer(organisationId, agent.userId)) : (await companyType(db, organisationId)) ? "version" : "no-type";
  return makeSpacesRefusal(how, words);
}

/** Why switching `makeSpaces` on cannot work now, in words, or null: no type linked, or a new space the brain could not file in. */
export function makeSpacesRefusal(how: BrainFiling | "no-type", words: BrainWords): { why: string; fix: string; who: "admins" } | null {
  if (how === "version" || how === "proposal") return null;
  if (how === "no-type") return { why: "No space type here is linked to Fennec companies, so no space can be made for one.", fix: "A manager links a space type to Fennec companies (Settings, Space types).", who: "admins" };
  if (how === "narrowed") return { why: `A new ${words.space} starts so that only some people can open it, and the brain's agent is not one of them, so it could file nothing there.`, fix: `A manager lets everyone in the organisation open a new ${words.space} (Settings, Space types, "A new one starts").`, who: "admins" };
  if (how === "read-only") return { why: `The type of a ${words.space} lets AI only read there, so the brain could file nothing in a new one.`, fix: "A manager lets agents suggest or write in that space type (Settings, Space types).", who: "admins" };
  return { why: `The brain's agent could read a new ${words.space} but neither write nor suggest there.`, fix: "A manager lets agents write in that space type (Settings, Space types).", who: "admins" };
}

/**
 * What switching `makeSpaces` on does, in the organisation's words: where the space comes from, who manages it, and
 * who will read the notes of a call filed there (a new space's default visibility). Never less than what happens.
 */
export async function makeSpacesWords(db: DbOrTx, organisationId: string, words: BrainWords): Promise<string> {
  const type = await companyType(db, organisationId);
  if (!type) return "No space type here is linked to Fennec companies, so no space can be made for one: a manager links one (Settings, Space types) first.";
  const manager = await defaultManager(db, organisationId);
  const who = manager?.chosen ? "the person chosen under Settings, Fennec" : "the organisation's oldest active manager (or the person a manager chooses under Settings, Fennec)";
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
