import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { newId } from "@/common/ids";

/**
 * The Gmail sync ledger's tombstone, end to end.
 *
 * Bastian: "email drafts are saving in Fennec as sent email". The
 * `notDraft` guard stopped new ones; these are about the ones already written,
 * and about what happens when somebody clears one.
 *
 * A row in `google_synced_items` is what stops the background sync writing a
 * message onto a timeline twice — and `activity_id IS NULL` on a kept row is
 * what `scripts/retract-synced-drafts.ts` writes to mean "retracted, never
 * again" (auto-sync-core's `shouldRerecord` enforces it for email).
 *
 * Two things had to be true for that to hold and neither was:
 *  - deleting the note from the timeline had to produce the same state, rather
 *    than a ledger row pointing at a deleted activity — `activity_id` has no
 *    foreign key, so nothing cleaned it up;
 *  - the manual import had to be able to tell a tombstone from a live row, so a
 *    rep pressing Import gets the message back instead of a green tick over
 *    nothing.
 */
describe("gmail sync ledger tombstone", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let recordActivity: typeof import("@/modules/activities/service").recordActivity;
  let deleteActivity: typeof import("@/modules/activities/service").deleteActivity;
  let listSyncedEmails: typeof import("@/modules/integrations/google/residue").listSyncedEmails;

  let userId: string;
  let contactId: string;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ recordActivity, deleteActivity } = await import("@/modules/activities/service"));
    ({ listSyncedEmails } = await import("@/modules/integrations/google/residue"));

    userId = newId("usr");
    contactId = newId("cnt");
    await db.insert(schema.users).values({
      id: userId,
      email: `rep-${userId}@codefox.ai`,
      name: "Rep",
      role: "member",
    });
    await db.insert(schema.contacts).values({
      id: contactId,
      firstName: "Thabo",
      lastName: "Ncube",
      email: `thabo-${contactId}@fairviewpromotions.test`,
      source: "manual",
    });
  });

  afterAll(async () => {
    await db.delete(schema.googleSyncedItems).where(eq(schema.googleSyncedItems.userId, userId));
    await db.delete(schema.activities).where(eq(schema.activities.contactId, contactId));
    await db.delete(schema.contacts).where(eq(schema.contacts.id, contactId));
    await db.delete(schema.users).where(eq(schema.users.id, userId));
    await sql.end({ timeout: 5 });
  });

  it("deleting a synced email note clears the ledger pointer instead of stranding it", async () => {
    const externalId = `<msg-${newId("x")}@mail.gmail.com>`;
    const activityId = await db.transaction((tx) =>
      recordActivity(tx, {
        kind: "note",
        subjectType: "contact",
        subjectId: contactId,
        contactId,
        actorUserId: userId,
        title: "Email — Proposal v3",
        body: "Draft body",
        payload: { source: "gmail-sync", gmailMessageId: "abc123" },
      }),
    );
    const ledgerId = newId("gsi");
    await db.insert(schema.googleSyncedItems).values({
      id: ledgerId,
      userId,
      itemKind: "email",
      externalId,
      contactId,
      activityId,
    });

    await db.transaction((tx) => deleteActivity(tx, activityId));

    const [ledger] = await db
      .select()
      .from(schema.googleSyncedItems)
      .where(eq(schema.googleSyncedItems.id, ledgerId));

    // The row survives — it is what keeps the background sync from re-writing
    // the message — but it no longer claims an activity that is gone.
    expect(ledger).toBeDefined();
    expect(ledger!.activityId).toBeNull();

    const remaining = await db
      .select()
      .from(schema.activities)
      .where(eq(schema.activities.id, activityId));
    expect(remaining).toHaveLength(0);
  });

  it("leaves ledger rows for other activities alone", async () => {
    const keptActivityId = await db.transaction((tx) =>
      recordActivity(tx, {
        kind: "note",
        subjectType: "contact",
        subjectId: contactId,
        contactId,
        actorUserId: userId,
        title: "Email — Keep me",
        body: "Real correspondence",
        payload: { source: "gmail-sync", gmailMessageId: "keep1" },
      }),
    );
    const goneActivityId = await db.transaction((tx) =>
      recordActivity(tx, {
        kind: "note",
        subjectType: "contact",
        subjectId: contactId,
        contactId,
        actorUserId: userId,
        title: "Email — Delete me",
        body: "Draft",
        payload: { source: "gmail-sync", gmailMessageId: "gone1" },
      }),
    );
    const keptLedger = newId("gsi");
    const goneLedger = newId("gsi");
    await db.insert(schema.googleSyncedItems).values([
      { id: keptLedger, userId, itemKind: "email", externalId: `<keep-${keptLedger}@m>`, contactId, activityId: keptActivityId },
      { id: goneLedger, userId, itemKind: "email", externalId: `<gone-${goneLedger}@m>`, contactId, activityId: goneActivityId },
    ]);

    await db.transaction((tx) => deleteActivity(tx, goneActivityId));

    const rows = await db
      .select()
      .from(schema.googleSyncedItems)
      .where(and(eq(schema.googleSyncedItems.userId, userId), eq(schema.googleSyncedItems.contactId, contactId)));
    const kept = rows.find((r) => r.id === keptLedger);
    const gone = rows.find((r) => r.id === goneLedger);
    expect(kept!.activityId).toBe(keptActivityId);
    expect(gone!.activityId).toBeNull();
  });

  it("reads the newest rows first, capped", async () => {
    // Dated well past anything else in the ledger, because the read is not
    // scoped to one user: these three have to be the newest rows there are.
    const base = new Date("2999-01-01T00:00:00Z").getTime();
    for (const [i, title] of ["oldest", "middle", "newest"].entries()) {
      const activityId = await db.transaction((tx) =>
        recordActivity(tx, {
          kind: "note",
          subjectType: "contact",
          subjectId: contactId,
          contactId,
          actorUserId: userId,
          title: `Email — ${title}`,
          body: "Draft",
          occurredAt: new Date(base + i * 60_000),
          payload: { source: "gmail-sync", gmailMessageId: `cap${i}` },
        }),
      );
      const ledgerId = newId("gsi");
      await db.insert(schema.googleSyncedItems).values({
        id: ledgerId,
        userId,
        itemKind: "email",
        externalId: `<cap-${ledgerId}@m>`,
        contactId,
        activityId,
      });
    }

    // The cap on the old ascending order would have kept the OLDEST rows and
    // hidden exactly the recent residue the settings page is opened for.
    const first = await listSyncedEmails(db, 2);
    expect(first.rows.map((r) => r.title)).toEqual(["Email — newest", "Email — middle"]);
    // And the count is of the whole ledger, not of the page — the header reads
    // it, so a capped page must never be able to report itself as the total.
    expect(first.total).toBeGreaterThan(first.rows.length);

    // The page past the cap is reachable, which is the point: this screen's
    // buttons retract rows, so a row it cannot show is a row nobody can clear.
    const second = await listSyncedEmails(db, 2, 2);
    expect(second.total).toBe(first.total);
    const firstIds = new Set(first.rows.map((r) => r.ledgerId));
    for (const row of second.rows) expect(firstIds.has(row.ledgerId)).toBe(false);
  });

  it("does not touch the ledger for a kind it refuses to delete", async () => {
    const systemActivityId = await db.transaction((tx) =>
      recordActivity(tx, {
        kind: "stage_changed",
        subjectType: "contact",
        subjectId: contactId,
        contactId,
        actorUserId: userId,
        title: "Stage changed",
      }),
    );
    const ledgerId = newId("gsi");
    await db.insert(schema.googleSyncedItems).values({
      id: ledgerId,
      userId,
      itemKind: "email",
      externalId: `<sys-${ledgerId}@m>`,
      contactId,
      activityId: systemActivityId,
    });

    const result = await db.transaction((tx) => deleteActivity(tx, systemActivityId));
    expect(result).toBeNull();

    const [ledger] = await db
      .select()
      .from(schema.googleSyncedItems)
      .where(eq(schema.googleSyncedItems.id, ledgerId));
    expect(ledger!.activityId).toBe(systemActivityId);
  });
});
