import { afterAll, afterEach, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, sql, type DbOrTx } from "@/db/client";
import * as s from "@/db/schema";
import { newId } from "@/common/ids";
import { features } from "@/config/env";
import { importNotesCsv } from "@/modules/activities/notes-csv";
import { importDealsCsv } from "@/modules/deals/csv";
import { importTasksCsv } from "@/modules/tasks/csv";

afterAll(() => sql.end({ timeout: 5 }));
afterEach(() => vi.restoreAllMocks());

const rollback = new Error("rollback fixture");
async function rolledBack(run: (tx: DbOrTx) => Promise<void>) {
  try {
    await db.transaction(async (tx) => {
      await run(tx);
      throw rollback;
    });
  } catch (err) {
    if (err !== rollback) throw err;
  }
}

/** A rep, and two opportunities of one title (one each for Ada and Grace), made by the deals import. */
async function fixture(tx: DbOrTx) {
  vi.spyOn(features, "pulseHandoff").mockReturnValue(false);
  const rep = newId("usr");
  await tx.insert(s.users).values({ id: rep, email: `${rep}@example.test`, name: `Rep ${rep}`, role: "member" });
  const ada = `ada-${rep}@example.test`;
  const grace = `grace-${rep}@example.test`;
  await importDealsCsv(
    tx,
    `Title,Contact,Contact email,Company\nRenewal ${rep},Ada Lovelace,${ada},Analytical ${rep}\nRenewal ${rep},Grace Hopper,${grace},Harvard ${rep}\n`,
    rep,
  );
  const [adaRow] = await tx.select().from(s.contacts).where(eq(s.contacts.normalizedEmail, ada));
  const deals = await tx.select().from(s.deals).where(eq(s.deals.title, `Renewal ${rep}`));
  return { rep, ada, grace, adaId: adaRow!.id, adaCompany: adaRow!.companyId!, adaDeal: deals.find((d) => d.contactId === adaRow!.id)! };
}

it("imports notes dated their day onto the record each names, refuses what it cannot find, and skips a second run", async () => {
  await rolledBack(async (tx) => {
    const { rep, ada, adaId, adaCompany, adaDeal } = await fixture(tx);
    const csv = [
      "Date,Title,Note,Contact email,Company,Opportunity",
      `2026-03-02,Kick-off,"Agreed the scope.\nFirst delivery in April.",${ada},,Renewal ${rep}`,
      `14/02/2026,,Prefers email.,${ada},,`,
      `2026-01-10,,Board approved.,,Analytical ${rep},`,
      `2026-01-11,,Which one?,,,Renewal ${rep}`,
      `2026-01-12,,Nobody,nobody-${rep}@example.test,,`,
      `2026-01-13,,On nothing,,,`,
    ].join("\n");
    const first = await importNotesCsv(tx, csv, rep);
    expect(first.created).toBe(3);
    expect(first.refused.map((r) => [r.row, r.reason.split(":")[0]])).toEqual([
      [4, `More than one opportunity is called “Renewal ${rep}”`],
      [5, `No contact has the email nobody-${rep}@example.test.`],
      [6, "Name what the note is on"],
    ]);

    const notes = await tx.select().from(s.activities).where(and(eq(s.activities.kind, "note"), eq(s.activities.actorUserId, rep)));
    const byBody = new Map(notes.map((n) => [n.body, n]));
    const kickoff = byBody.get("Agreed the scope.\nFirst delivery in April.")!;
    expect([kickoff.subjectType, kickoff.subjectId, kickoff.dealId, kickoff.contactId, kickoff.title, kickoff.payload]).toEqual([
      "deal", adaDeal.id, adaDeal.id, adaId, "Kick-off", { source: "csv-import" },
    ]);
    expect(kickoff.occurredAt.toISOString()).toBe("2026-03-01T20:00:00.000Z");
    expect([byBody.get("Prefers email.")?.subjectType, byBody.get("Prefers email.")?.subjectId, byBody.get("Prefers email.")?.title]).toEqual(["contact", adaId, "Note"]);
    expect([byBody.get("Board approved.")?.subjectType, byBody.get("Board approved.")?.subjectId]).toEqual(["company", adaCompany]);

    const again = await importNotesCsv(tx, csv, rep);
    expect([again.created, again.duplicates.map((d) => d.row)]).toEqual([0, [1, 2, 3]]);
  });
});

it("imports tasks open and done, owned and linked as each row says, through the complete path", async () => {
  await rolledBack(async (tx) => {
    const { rep, ada, adaId, adaDeal } = await fixture(tx);
    const gone = newId("usr");
    await tx.insert(s.users).values({ id: gone, email: `${gone}@example.test`, name: `Gone ${gone}`, role: "member", disabledAt: new Date() });
    const csv = [
      "Title,Notes,Due,Owner,Kind,Status,Done on,Contact email,Opportunity",
      `Call about the renewal,Ask about volumes,2026-12-01,,call,open,,${ada},Renewal ${rep}`,
      `Send the order form,,2026-03-20,Rep ${rep},email,done,2026-03-19,${ada},`,
      `Loose end,,,,,,,,`,
      `Left the team,,,Gone ${gone},,,,,`,
      `Odd kind,,,,meeting,,,,`,
    ].join("\n");
    const first = await importTasksCsv(tx, csv, rep);
    expect(first.created).toBe(3);
    expect(first.refused.map((r) => r.row)).toEqual([4, 5]);

    const made = await tx.select().from(s.tasks).where(eq(s.tasks.createdBy, rep));
    const byTitle = new Map(made.map((t) => [t.title, t]));
    const call = byTitle.get("Call about the renewal")!;
    expect([call.dealId, call.contactId, call.ownerId, call.kind, call.completedAt, call.body]).toEqual([adaDeal.id, adaId, rep, "call", null, "Ask about volumes"]);
    const sent = byTitle.get("Send the order form")!;
    expect([sent.dealId, sent.contactId, sent.kind, sent.completedAt?.toISOString().slice(0, 10)]).toEqual([null, adaId, "email", "2026-03-19"]);
    // Completed through the service: its audit row and its timeline entry, dated the day it was done.
    const [audit] = await tx.select().from(s.auditEvents).where(and(eq(s.auditEvents.entityId, sent.id), eq(s.auditEvents.action, "task.completed")));
    expect(audit).toBeDefined();
    const [entry] = await tx.select().from(s.activities).where(and(eq(s.activities.kind, "task_done"), eq(s.activities.contactId, adaId)));
    expect(entry?.occurredAt.toISOString().slice(0, 10)).toBe("2026-03-19");
    expect(byTitle.get("Loose end")).toMatchObject({ contactId: null, dealId: null, subjectId: null, ownerId: rep });

    const again = await importTasksCsv(tx, csv, rep);
    expect([again.created, again.duplicates.map((d) => d.row)]).toEqual([0, [1, 2, 3]]);
  });
});
