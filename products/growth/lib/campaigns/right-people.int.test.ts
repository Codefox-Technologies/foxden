import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { closeDb, getDb } from "@/lib/db/client";
import { campaigns, contacts, enrolments, fennecDeals, outreachDomains, outreachMailboxes, users } from "@/lib/db/schema";
import type { User } from "@/lib/auth/session";
import { addToSequence, previewEnrolment, releaseEnrolments, waitingNow } from "@/lib/outbound/enrol";
import { startSequence } from "@/lib/outbound/release";
import { createSequence, sequenceWithVersions, workingVersion } from "@/lib/outbound/sequences";
import { contactId, passingDocument, seedAudience, seedSending } from "@/lib/test/campaigns";
import { closeOwner, resetDb } from "@/lib/test/db";
import { checkCampaign, getCampaign } from "./campaigns";

// The practice mail route: a practice mailbox may start a sequence only with it, and nothing leaves the machine.
process.env.EMAIL_FILE_DIR ??= mkdtempSync(path.join(tmpdir(), "growth-right-people-"));

const NOW = new Date("2026-12-22T12:00:00Z");
const hours = (n: number) => new Date(NOW.getTime() + n * 3_600_000);
let manager: User;

beforeEach(async () => {
  await resetDb();
  [manager] = (await getDb().insert(users).values({ id: "usr_manager", email: "manager@growth.test", name: "Manager", role: "admin" }).returning()) as [User];
});
afterAll(async () => {
  await closeOwner();
  await closeDb();
});

it("counts who a campaign reaches now and at a chosen time, and when everyone at the cap could get it", async () => {
  const db = getDb();
  const { senderId } = await seedSending(db);
  await seedAudience(db, { mailable: 5, unsubscribed: 2, suppressed: 1 });
  await db.execute(sql`UPDATE instance_settings SET cap_emails = 2, cap_days = 7`);
  const values = { topicId: "top_newsletter", audience: "topic" as const, senderId, subject: "Hello", document: passingDocument(), createdBy: manager.id };
  await db.insert(campaigns).values([1, 2, 3].map((n) => ({ ...values, id: `cmp_past${n}`, name: `Past ${n}`, state: "sent" as const })));
  await db.insert(campaigns).values({ ...values, id: "cmp_new", name: "New" });
  // Person 1 had two emails, the older 6 days ago; person 2 two, 3 days ago and 1; person 3 one; person 4 two, one of them past the window.
  for (const [campaign, person, ago] of [[1, 1, 144], [2, 1, 24], [1, 2, 72], [2, 2, 24], [1, 3, 24], [1, 4, 200], [2, 4, 24]] as const)
    await db.execute(sql`
      INSERT INTO campaign_recipients (campaign_id, contact_id, email, state, allowance_taken, first_attempt_at)
      VALUES (${`cmp_past${campaign}`}, ${contactId(person)}, ${`p${person}@example.test`}, 'sent', true, ${hours(-ago).toISOString()})`);
  const draft = (await getCampaign(db, "cmp_new"))!;
  const reach = async (at?: Date) => (await checkCampaign(db, draft, manager, NOW, at)).reach;

  // The window clears for person 1 a day from now (7 days after their older email), for person 2 four days from now.
  expect(await reach()).toEqual({ at: NOW, exact: true, willReceive: 3, heldBack: { unsubscribed: 2, suppressed: 1, capped: 2 }, allClearAt: hours(96) });
  expect(await reach(hours(48))).toMatchObject({ at: hours(48), exact: false, willReceive: 4, heldBack: { capped: 1 }, allClearAt: hours(96) });
  expect(await reach(hours(96))).toMatchObject({ exact: false, willReceive: 5, allClearAt: null });
  expect((await checkCampaign(db, draft, manager, NOW)).audience).toMatchObject({ total: 8, receive: 5 });
});

it("leaves customers and people in an open deal out of an add, unless a person on screen chooses them", async () => {
  const db = getDb();
  const D = "outreach.larkmoor.test";
  await db.insert(outreachDomains).values({ id: "dom_out", domain: D, organisation: D, status: "passing", dkimSelector: "google", checks: { mx: { state: "pass", sentence: "", found: "", add: [] } } as never, createdBy: manager.id });
  await db.insert(outreachMailboxes).values({ id: "mbx_out", domainId: "dom_out", address: `hello@${D}`, ownerId: manager.id, provider: "practice", state: "active", createdBy: manager.id });
  const people = ["customer", "open", "lost", "stranger"];
  await db.insert(contacts).values(people.map((p) => ({ id: `con_${p}`, email: `${p}@example.test`, normalizedEmail: `${p}@example.test`, firstName: p, source: "added" as const, fennecContactId: p === "stranger" ? null : `fen_${p}` })));
  await db.insert(fennecDeals).values(([["customer", "won"], ["open", "open"], ["lost", "lost"]] as const).map(([p, status]) => ({ id: `deal_${p}`, title: p, status, currency: "USD", contactFennecIds: [`fen_${p}`], openedAt: NOW, wonAt: status === "won" ? NOW : null, lostAt: status === "lost" ? NOW : null, url: "https://fennec.test/d", fennecUpdatedAt: NOW })));
  const made = await createSequence(db, manager, { starter: "lost_deals", name: "Any news" });
  if ("error" in made) throw new Error(made.error);
  const started = await startSequence(db, manager, made.id, { fingerprint: workingVersion((await sequenceWithVersions(db, made.id))!)!.fingerprint, via: "screen" });
  if ("error" in started) throw new Error(started.error);
  const ids = people.map((p) => `con_${p}`);
  const reasonWords = "A new depot.";
  const mx = () => true;
  const preview = async (evenInDeal: string[] = []) => {
    const p = await previewEnrolment(db, made.id, ids, { mx, reasons: Object.fromEntries(ids.map((id) => [id, reasonWords])), evenInDeal });
    if ("error" in p) throw new Error(p.error);
    return p;
  };
  const who = async (evenInDeal: string[] = []) => Object.fromEntries((await preview(evenInDeal)).people.map((x) => [x.name, x.in ? "in" : x.why]));
  expect(await who()).toEqual({ customer: "in_deal", open: "in_deal", lost: "in", stranger: "in" });
  expect(await who(["con_customer"])).toMatchObject({ customer: "in", open: "in_deal" });
  expect((await preview(["con_customer"])).people[0]!.inDeal).toBe("customer became a customer on 22 December 2026.");

  const one = [{ contactId: "con_customer", evenInDeal: true }];
  expect(await addToSequence(db, manager, made.id, one, "tool", { mx, reasonWords })).toHaveProperty("error");
  expect(await addToSequence(db, manager, made.id, [{ contactId: "con_customer" }], "rule", { mx, reasonWords })).toMatchObject({ entered: 0, leftOut: 1 });
  expect(await addToSequence(db, manager, made.id, [{ contactId: "con_customer" }], "tool", { mx, reasonWords })).toMatchObject({ entered: 0, waiting: 1 });
  const waits = (await waitingNow(db, made.id)).people[0]!;
  expect(waits.inDeal).toBe("customer became a customer on 22 December 2026.");
  const pick = [{ id: waits.enrolment.id, print: waits.print }];
  expect(await releaseEnrolments(db, manager, made.id, pick)).toMatchObject({ released: 0, heldForLess: [{ name: "customer" }] });
  expect(await releaseEnrolments(db, manager, made.id, pick, new Date(), [waits.enrolment.id])).toMatchObject({ released: 1 });

  expect(await addToSequence(db, manager, made.id, [{ contactId: "con_open" }], "journey", { mx, reasonWords })).toMatchObject({ entered: 1 });
});
