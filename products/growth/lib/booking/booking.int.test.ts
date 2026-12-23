import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.assign(process.env, { BASE_URL: "https://growth.example.test", GROWTH_ARCTIC_SECRET: "growth-arctic-pair-secret-0123456789abcdef", RECALL_ORIGIN: "http://127.0.0.1:9" });
});

const { eq } = await import("drizzle-orm");
const { answers, refuse } = await import("@codefox/shared/suite/door.ts");
const { bookingDefaultLink } = await import("@codefox/shared/suite/growth-messages.ts");
const { standInDoor } = await import("@codefox/shared/testing/suite-door.ts");
const { buildSuiteEvent } = await import("@codefox/shared/contracts/suite-events.ts");
const { resetDb, closeOwner } = await import("@/lib/test/db");
const { closeDb, getDb } = await import("@/lib/db/client");
const { campaigns, contacts, linkBookings, pages, pageVersions, touches, users } = await import("@/lib/db/schema");
const { passingDocument } = await import("@/lib/test/campaigns");
const { setArcticFetchForTests } = await import("@/lib/outbound/arctic");
const { checkPage } = await import("@/lib/pages/document");
const { linkBooked } = await import("./booked");
const { answerBook, forgetBookingPages } = await import("./http");
const { bookingRefOf, emailBookUrl, readBookingSource } = await import("./links");
const { BOOKING_WORDS } = await import("./words");

const PAGE = "pag_0000000000000001";
const TOM = "https://meet.larkmoor.example/b/tom-intro?utm=x";
const arctic = { links: new Map<string, string | null>(), status: 200, asked: 0 };
const pageDoc = (userId: string) =>
  checkPage({ version: 1, settings: {}, blocks: [{ type: "booking", id: "book0001", label: "Book a time", userId, align: "left" }] }).document!;
const booked = (ref: string | null, meetingId = "bk_1", occurredAt = "2026-12-01T10:00:00.000Z") =>
  ({ ...buildSuiteEvent({ id: `mbook_${meetingId}`.padEnd(18, "0"), type: "arctic.meeting.booked", orgId: null, subject: { meetingId, bookingTypeId: "bkt_1" }, data: { ref } }), occurredAt });
const get = (token: string, ip = "198.51.100.7") => answerBook(new Request(`https://growth.example.test/book/${token}`, { headers: { "x-forwarded-for": ip } }), token, { db: getDb() });
const tokenOf = (url: string) => url.slice(url.lastIndexOf("/") + 1);
const rows = () => getDb().select().from(linkBookings).orderBy(linkBookings.meetingId);

afterAll(async () => {
  setArcticFetchForTests(null);
  await closeOwner();
  await closeDb();
});

beforeEach(async () => {
  await resetDb();
  forgetBookingPages();
  Object.assign(arctic, { status: 200, asked: 0 });
  arctic.links = new Map([["tom@larkmoor.example", TOM]]);
  setArcticFetchForTests(standInDoor("recall", process.env.GROWTH_ARCTIC_SECRET!, [answers(bookingDefaultLink, ({ email }) => {
    arctic.asked += 1;
    return arctic.status === 200 ? { url: arctic.links.get(email) ?? null, title: null } : refuse("down", arctic.status);
  })]));
  const db = getDb();
  await db.insert(users).values([
    { id: "usr_tom00001", email: "tom@larkmoor.example", name: "Tom Becker", role: "member" },
    { id: "usr_ada00001", email: "ada@larkmoor.example", name: "Ada Quill", role: "member" },
    { id: "usr_bot00001", email: "bot@larkmoor.example", name: "Agent", role: "member", kind: "agent" },
  ]);
  await db.insert(contacts).values({ id: "con_dev00001", email: "dev@ostrander.example", normalizedEmail: "dev@ostrander.example", source: "added" });
  await db.insert(campaigns).values({ id: "cmp_winter01", name: "Winter open day", document: passingDocument(), state: "sent" });
  await db.insert(pages).values({ id: PAGE, name: "Spring launch", slug: "spring-launch", draft: pageDoc("usr_tom00001") });
  await db.insert(pageVersions).values({ id: "pgv_0000000000000001", pageId: PAGE, number: 1, document: pageDoc("usr_tom00001"), name: "Spring launch", publishedAt: new Date() });
  await db.update(pages).set({ liveVersionId: "pgv_0000000000000001" }).where(eq(pages.id, PAGE));
});

describe("a booking link's address", () => {
  it("sends a page's visitor to the person its published block names, never one the draft names", async () => {
    await getDb().update(pages).set({ draft: pageDoc("usr_ada00001") }).where(eq(pages.id, PAGE));
    const res = await get(`${PAGE}.book0001`);
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get("location")!);
    expect(to.pathname).toBe("/b/tom-intro");
    expect(readBookingSource(to.searchParams.get("ref"))).toEqual({ pageId: PAGE });
  });

  it("answers a sentence, never a redirect, for a link that is not ours or names nobody with a page", async () => {
    const good = tokenOf(emailBookUrl({ campaignId: "cmp_winter01", contactId: "con_dev00001", memberId: "usr_tom00001" }));
    const forged = `${good.slice(0, -1)}${good.endsWith("A") ? "B" : "A"}`;
    const swapped = good.replace("usr_tom00001", "usr_ada00001");
    for (const token of [forged, swapped, "nothing", `${PAGE}.nosuch01`, "pag_0000000000000009.book0001"]) {
      const res = await get(token);
      expect([token, res.status, res.headers.get("location")]).toEqual([token, 404, null]);
    }
    for (const memberId of ["usr_bot00001", "usr_ada00001"]) {
      const res = await get(tokenOf(emailBookUrl({ campaignId: "cmp_winter01", contactId: "con_dev00001", memberId })));
      expect([memberId, res.status, await res.text()]).toEqual([memberId, 404, BOOKING_WORDS.gone]);
    }
    await getDb().update(pages).set({ liveVersionId: null }).where(eq(pages.id, PAGE));
    expect([(await get(`${PAGE}.book0001`)).status, await (await get(`${PAGE}.book0001`)).text()]).toEqual([404, BOOKING_WORDS.goneOnPage]);
  });
});

describe("a booking Arctic reports", () => {
  it("with no reference, a forged one, or one naming what is gone is not kept", async () => {
    const good = bookingRefOf({ campaignId: "cmp_winter01", contactId: "con_dev00001" });
    const refs = [null, "anything", `${good.slice(0, -1)}${good.endsWith("A") ? "B" : "A"}`, bookingRefOf({ campaignId: "cmp_nosuch01", contactId: "con_dev00001" }), bookingRefOf({ campaignId: "cmp_winter01", contactId: "con_gone0001" }), bookingRefOf({ pageId: "pag_0000000000000009" })];
    for (const [i, ref] of refs.entries()) expect([i, await linkBooked(getDb(), booked(ref, `bk_${i}`))]).toEqual([i, "ignored"]);
    expect(await rows()).toEqual([]);
    expect(await getDb().select().from(touches)).toEqual([]);
  });

  it("goes with its reader when they are erased", async () => {
    await linkBooked(getDb(), booked(bookingRefOf({ campaignId: "cmp_winter01", contactId: "con_dev00001" })));
    await getDb().delete(contacts).where(eq(contacts.id, "con_dev00001"));
    expect(await rows()).toEqual([]);
  });
});
