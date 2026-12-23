import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { auditEvents, complianceAsks, contacts } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { askErase } from "@/lib/compliance/people/erase-asks";
import { erasePerson } from "@/lib/compliance/people/erase";
import { startPersonExport } from "@/lib/compliance/people/export";
import { findPerson, handledBefore } from "@/lib/compliance/people/find";
import { stopPerson } from "@/lib/compliance/people/stops";
import { subjectOf } from "@/lib/compliance/people/subject";
import type { SeedCtx } from "./ctx";
import { storyContacts } from "./story-people";

/** Nothing here: this area's part runs late. */
export async function seedCompliance(_ctx: SeedCtx): Promise<void> {}

/** Never a named demo customer. */
const STRANGER = "r.okafor.request@example.net";

export async function seedComplianceLate(ctx: SeedCtx): Promise<void> {
  await erasedStranger(ctx);
  await seedComplianceEverything(ctx);
}

/** The erase is asked through an assistant and waits for a person's click. Once each, by address. */
const ASKED_ERASE = "m.duval.request@example.org";
async function seedComplianceEverything(ctx: SeedCtx): Promise<void> {
  const { db, tamsin, now } = ctx;
  const day = (back: number) => new Date(now.getTime() - back * 86_400_000).toISOString().slice(0, 10);
  // By address, never by a run's random ids, and never a person the stories name.
  const story = await storyContacts(db);
  const someone = async (offset: number) =>
    (await db.select({ id: contacts.id, email: contacts.normalizedEmail }).from(contacts).where(and(isNull(contacts.archivedAt), isNotNull(contacts.company))).orderBy(sql`md5(${contacts.normalizedEmail})`)).filter((c) => !story.has(c.id))[offset]?.email ?? null;
  // By the request's own record: the person at an offset moves when a later part of the seed adds
  // customers, so a second run would ask for a second copy and a second stop from whoever is there by
  // then.
  const first = async (action: string) => !(await db.select({ id: auditEvents.id }).from(auditEvents).where(eq(auditEvents.action, action)).limit(1)).length;
  const exported = (await first("compliance.person_exported")) ? await someone(120) : null;
  if (exported && !(await handledBefore(db, exported))) {
    const made = await startPersonExport(db, tamsin, { email: exported, handles: [] }, { via: "screen" });
    if ("error" in made) throw new Error(`The demo's data request: ${made.error}`);
  }
  const stopped = (await first("compliance.person_stopped")) ? await someone(121) : null;
  if (stopped && !(await handledBefore(db, stopped))) {
    const done = await stopPerson(db, tamsin, { email: stopped, handles: [] }, "all", { via: "screen", received: day(3) });
    if ("error" in done) throw new Error(`The demo's stop request: ${done.error}`);
  }
  if (!(await db.select({ id: complianceAsks.id }).from(complianceAsks).limit(1)).length) {
    const at = new Date(now.getTime() - 6 * 86_400_000);
    await db.insert(contacts).values({ id: newId("con"), email: ASKED_ERASE, normalizedEmail: ASKED_ERASE, source: "added", createdAt: at, updatedAt: at }).onConflictDoNothing();
    const input = { email: ASKED_ERASE, handles: [] };
    const record = await findPerson(db, await subjectOf(db, input), ASKED_ERASE);
    // Through a tool acting with Tamsin's rights (only a manager may ask), so it waits for her click.
    const asked = await askErase(db, tamsin, input, record.fingerprint, "She wrote to hello@ asking us to delete everything we hold on her.");
    if ("error" in asked) throw new Error(`The demo's erase ask: ${asked.error}`);
  }
}

async function erasedStranger(ctx: SeedCtx): Promise<void> {
  const { db, tamsin } = ctx;
  // Once: a demo seeded again keeps its one erased request.
  if (await handledBefore(db, STRANGER)) return;
  const at = new Date(ctx.now.getTime() - 20 * 86_400_000);
  await db.insert(contacts).values({ id: newId("con"), email: STRANGER, normalizedEmail: STRANGER, source: "added", createdAt: at, updatedAt: at }).onConflictDoNothing();
  const input = { email: STRANGER, handles: [] };
  const record = await findPerson(db, await subjectOf(db, input), STRANGER);
  const day = new Date(ctx.now.getTime() - 2 * 86_400_000).toISOString().slice(0, 10);
  const erased = await erasePerson(db, tamsin, input, { fingerprint: record.fingerprint, received: day });
  if ("error" in erased) throw new Error(`The demo's erased request: ${erased.error}`);
}
