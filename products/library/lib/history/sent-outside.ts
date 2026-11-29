import { spaceRightIncludes } from "@codefox/shared/access";
import { and, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { audit, outsideSends, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { NotFoundError } from "@/lib/spaces/access";
import { emitSignedOff } from "@/lib/suite-events/signed-off";
import { pageAccess } from "@/lib/write/access";
import type { Person } from "./history";

/**
 * A version sent outside Library (0073; design §6.4, "Sent means signed off"). A room add or publish and a pinned share
 * record themselves; a deck sent from someone's own mail, handed over in a meeting or sent before Library existed does
 * not, so a person says so: "Record as sent" on History, or `record_sent` over MCP. It then counts as sent everywhere
 * the others do (`sentRecord`, `sentVersions`), so it is signed off too.
 *
 * - **A person's act:** an agent identity is refused, as it is every other sign-off. A person's own Claude records as
 *   the person, and `how` says it came over MCP.
 * - **The page's editors:** recording needs the edit right in the page's space, as naming a version does. It changes
 *   nothing on the page, so a mirrored space's page may be recorded too.
 * - **Never an address:** the note says how it went in a few words, and one holding an address is refused.
 * - **One a day:** the same version recorded for the same day again answers the first record.
 * - **Withdrawn, never deleted:** a mistaken record is withdrawn, and History and every read stop counting it.
 */

export const MAX_SENT_NOTE = 140;

/** Why only a person records a send. */
export const PERSONS_ACT = "Sent means signed off, so recording a send is a person's act: an agent identity cannot record one. Ask a person to record it on the version's row in History.";

export class PersonsActError extends Error {
  constructor() {
    super(PERSONS_ACT);
  }
}

const ADDRESS = /[^\s@]+@[^\s@]+\.[^\s@]+/;

/** The day it went as YYYY-MM-DD, or why not: a real date, not before 2000, and not after today (a day's grace for time zones). */
export function sentOnProblem(raw: string, now = new Date()): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  const day = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
  if (!day || day.toISOString().slice(0, 10) !== raw) return "The day it was sent is a date like 2026-10-09.";
  if (raw < "2000-01-01") return "The day it was sent is in 2000 or later.";
  if (day.getTime() > now.getTime() + 86_400_000) return "The day it was sent is today or before: record a send once it has gone.";
  return null;
}

/** The note as kept (spaces folded, empty as none), or why not. */
export function sentNote(raw: string | null | undefined): { note: string | null } | { problem: string } {
  const note = (raw ?? "").replace(/\s+/g, " ").trim();
  if (note.length > MAX_SENT_NOTE) return { problem: `Say how it went in at most ${MAX_SENT_NOTE} characters.` };
  if (ADDRESS.test(note)) return { problem: "Leave addresses out of the note: say how it went, such as \"By email, from Bastian\"." };
  return { note: note || null };
}

async function editorsPage(db: DbOrTx, person: Person, pageId: string) {
  if (person.kind === "agent") throw new PersonsActError();
  const access = await pageAccess(db, { organisationId: person.organisationId, actor: { id: person.id, kind: person.kind }, pageId });
  if (!access || !spaceRightIncludes(access.right, "edit")) throw new NotFoundError();
  return access;
}

/** Records that a version of the page went outside Library on `sentOn`. Answers the record, and whether this call made it. */
export async function recordSentOutside(
  db: DbOrTx,
  person: Person,
  input: { pageId: string; version: number; sentOn: string; note?: string | null; how: "screen" | "mcp" },
): Promise<{ id: string; version: number; sentOn: string; note: string | null; created: boolean }> {
  await editorsPage(db, person, input.pageId);
  const dayProblem = sentOnProblem(input.sentOn);
  if (dayProblem) throw new Error(dayProblem);
  const said = sentNote(input.note);
  if ("problem" in said) throw new Error(said.problem);
  if (!Number.isSafeInteger(input.version)) throw new Error(`This page has no version ${input.version}.`);
  const org = person.organisationId;
  const [version] = await db
    .select({ id: versions.id })
    .from(versions)
    .where(and(eq(versions.organisationId, org), eq(versions.pageId, input.pageId), eq(versions.number, input.version)));
  if (!version) throw new Error(`This page has no version ${input.version}.`);

  const id = newId("osd");
  const made = await db
    .insert(outsideSends)
    .values({ id, organisationId: org, pageId: input.pageId, versionId: version.id, sentOn: input.sentOn, note: said.note, how: input.how, recordedBy: person.id })
    .onConflictDoNothing()
    .returning({ id: outsideSends.id });
  if (made.length) {
    await db.insert(audit).values({
      id: newId("aud"),
      organisationId: org,
      actorId: person.id,
      action: "version.sent_outside",
      subjectKind: "version",
      subjectId: version.id,
      detail: { pageId: input.pageId, version: input.version, sendId: id, sentOn: input.sentOn, how: input.how },
    });
    await emitSignedOff(db, { organisationId: org, pageId: input.pageId, version: input.version, how: "outside" });
    return { id, version: input.version, sentOn: input.sentOn, note: said.note, created: true };
  }
  const first = (await liveSend(db, org, input.pageId, input.version, input.sentOn))!;
  return { ...first, created: false };
}

/** The live record of this version's send on this day, if there is one (what a replayed `record_sent` answers). */
export async function liveSend(db: DbOrTx, organisationId: string, pageId: string, version: number, sentOn: string): Promise<{ id: string; version: number; sentOn: string; note: string | null } | null> {
  const [row] = await db
    .select({ id: outsideSends.id, note: outsideSends.note })
    .from(outsideSends)
    .innerJoin(versions, and(eq(versions.organisationId, outsideSends.organisationId), eq(versions.id, outsideSends.versionId)))
    .where(and(eq(outsideSends.organisationId, organisationId), eq(outsideSends.pageId, pageId), eq(versions.number, version), eq(outsideSends.sentOn, sentOn), isNull(outsideSends.withdrawnAt)));
  return row ? { id: row.id, version, sentOn, note: row.note } : null;
}

/** Withdraws a mistaken record of a send of this page. Answers whether this call withdrew it (false: it already was). */
export async function withdrawSentOutside(db: DbOrTx, person: Person, input: { pageId: string; sendId: string; how: "screen" | "mcp" }): Promise<{ withdrawn: boolean; version: number }> {
  await editorsPage(db, person, input.pageId);
  const org = person.organisationId;
  const [row] = await db
    .select({ id: outsideSends.id, versionId: outsideSends.versionId, number: versions.number, withdrawnAt: outsideSends.withdrawnAt })
    .from(outsideSends)
    .innerJoin(versions, and(eq(versions.organisationId, outsideSends.organisationId), eq(versions.id, outsideSends.versionId)))
    .where(and(eq(outsideSends.organisationId, org), eq(outsideSends.id, input.sendId), eq(outsideSends.pageId, input.pageId)))
    .for("update", { of: outsideSends });
  if (!row) throw new Error("This page has no recorded send by that id.");
  if (row.withdrawnAt) return { withdrawn: false, version: row.number };
  await db.update(outsideSends).set({ withdrawnAt: new Date(), withdrawnBy: person.id }).where(eq(outsideSends.id, row.id));
  await db.insert(audit).values({
    id: newId("aud"),
    organisationId: org,
    actorId: person.id,
    action: "version.sent_outside_withdrawn",
    subjectKind: "version",
    subjectId: row.versionId,
    detail: { pageId: input.pageId, version: row.number, sendId: row.id, how: input.how },
  });
  return { withdrawn: true, version: row.number };
}
