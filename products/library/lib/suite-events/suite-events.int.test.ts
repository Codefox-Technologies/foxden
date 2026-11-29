/**
 * Library's suite events (0104): each is written in the transaction of the act it describes, only while Admin is
 * connected, and carries ids, never a name, an address or a page's words; the delivery lane posts them to Admin.
 */
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SuiteEvent } from "@codefox/shared/contracts/suite-events.ts";
import { getDb } from "@/lib/db/client";
import { shares, suiteEventOutbox } from "@/lib/db/schema";
import { recordSentOutside } from "@/lib/history/sent-outside";
import { createShare } from "@/lib/shares/write";
import { logView } from "@/lib/shares/views";
import { post, readFor, seedVisitWorld, type Clock, type VisitWorld } from "@/lib/test/visits";
import { setAllowOutsideSharing } from "@/lib/spaces/write";
import { nameVersion } from "@/lib/write/versions";
import { flushSuiteEvents } from "./producer";
import { emitShareOpened } from "./rooms";

const config = vi.hoisted(() => ({ current: null as { origin: string; secret: string } | null }));
vi.mock("./config", () => ({ suiteEventsConfig: () => config.current }));
vi.hoisted(() => {
  process.env.LIBRARY_ROOM_TIME_ZONE = "Africa/Johannesburg";
  process.env.RESEND_API_KEY = "re_test_not_a_key";
  process.env.LIBRARY_EMAIL_FROM = "Library <library@example.test>";
});

const ADMIN = { origin: "https://admin.example.test", secret: "a-feed-secret-of-at-least-thirty-two-chars" };
const db = () => getDb();
const MIN = 60_000;
const HOUR = 60 * MIN;

async function sent(type?: SuiteEvent["type"]): Promise<SuiteEvent[]> {
  const rows = await db().select({ event: suiteEventOutbox.event }).from(suiteEventOutbox);
  return rows.map((r) => r.event).filter((e) => !type || e.type === type);
}
const ours = (w: VisitWorld, events: SuiteEvent[]) => events.filter((e) => e.orgId === w.org.id);

let w: VisitWorld;
let clock: Clock;

beforeEach(async () => {
  config.current = ADMIN;
  w = await seedVisitWorld();
  await setAllowOutsideSharing(db(), w.owner, w.space.id, true);
  clock = { t: Date.now() };
});

describe("nothing goes out while Admin is not connected", () => {
  it("writes no row for a share, an open or a question", async () => {
    config.current = null;
    const before = (await sent()).length;
    await createShare(db(), w.owner, w.doc, { kind: "link", version: 1, expiresInDays: null, password: null, verify: false, label: null });
    const sid = await readFor(w, clock, w.tokens.willem, { seconds: 60 });
    await post(clock, w.tokens.willem, "ask", { sid, item: w.items.who, body: "Who owns the code?" });
    expect((await sent()).length).toBe(before);
  });
});

describe("library.version.signed_off", () => {
  it("is said for a version shared outside, pinned to it, and never for a link that follows the latest or a colleague's share", async () => {
    const colleague = (await import("@/lib/test/shell-factories")).seedPerson;
    const mate = await colleague(w.org);
    await createShare(db(), w.owner, w.doc, { kind: "link", version: "latest", expiresInDays: null, password: null, verify: false, label: null });
    await createShare(db(), w.owner, w.doc, { kind: "member", email: mate.email, version: 1 });
    expect(ours(w, await sent("library.version.signed_off")).filter((e) => e.data.how === "share")).toEqual([]);

    const emailed = await createShare(db(), w.owner, w.doc, { kind: "email", email: "buyer@apex.test", version: 1, expiresInDays: null });
    expect(emailed, "ok" in emailed && !emailed.ok ? emailed.message : "").toMatchObject({ ok: true });
    const [e] = ours(w, await sent("library.version.signed_off")).filter((x) => x.data.how === "share");
    expect(e).toMatchObject({ product: "library", subject: { pageId: w.doc, spaceId: w.space.id }, data: { version: 1, how: "share", roomId: null } });
    expect(JSON.stringify(e)).not.toContain("buyer@apex.test"); // ids only, never the address
  });

  it("is said for a send recorded as made another way, and for a version a person names on screen, never for clearing a name", async () => {
    await recordSentOutside(db(), { ...w.owner, kind: "person" }, { pageId: w.doc, version: 1, sentOn: "2026-11-19", note: "By my own mail", how: "screen" });
    await nameVersion({ actor: { id: w.owner.id, kind: "person" }, organisationId: w.org.id, pageId: w.doc, version: 1, name: "Sent to Apex" });
    await nameVersion({ actor: { id: w.owner.id, kind: "person" }, organisationId: w.org.id, pageId: w.doc, version: 1, name: null });
    const hows = ours(w, await sent("library.version.signed_off")).filter((e) => e.subject.pageId === w.doc && e.data.how !== "room").map((e) => e.data.how);
    expect(hows).toEqual(["outside", "named"]);
  });

  it("is said for each page a room publishes, naming the room and the page's own space", async () => {
    const room = ours(w, await sent("library.version.signed_off")).filter((e) => e.data.how === "room" && e.data.roomId === w.roomId);
    expect(room.map((e) => e.subject.pageId)).toEqual(expect.arrayContaining([w.artifact, w.doc, w.deck]));
    expect(room).toHaveLength(4); // the home, Who we are, For Apex and the deck
    for (const e of room) expect(e.subject.spaceId).toBe(w.space.id);
  });
});

describe("library.room.opened", () => {
  it("is said a visitor's first open, not again that day, and again a day later; each visitor for themselves", async () => {
    await readFor(w, clock, w.tokens.willem, { seconds: 60 });
    const first = ours(w, await sent("library.room.opened"));
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ subject: { roomId: w.roomId, spaceId: w.space.id }, data: { inviteeId: w.inviteeIds.willem } });
    expect(JSON.stringify(first[0])).not.toContain("@");

    clock.t += 2 * HOUR; // a new visit the same day
    await readFor(w, clock, w.tokens.willem, { seconds: 60 });
    expect(ours(w, await sent("library.room.opened"))).toHaveLength(1);

    await readFor(w, clock, w.tokens.zia, { seconds: 60 });
    expect(ours(w, await sent("library.room.opened")).map((e) => e.data.inviteeId)).toEqual([w.inviteeIds.willem, w.inviteeIds.zia]);

    clock.t += 25 * HOUR;
    await readFor(w, clock, w.tokens.willem, { seconds: 60 });
    expect(ours(w, await sent("library.room.opened")).filter((e) => e.data.inviteeId === w.inviteeIds.willem)).toHaveLength(2);
  });
});

describe("library.room.question_asked", () => {
  it("is said for each question, with its id and never its words", async () => {
    const sid = await readFor(w, clock, w.tokens.willem, { seconds: 30 });
    await post(clock, w.tokens.willem, "ask", { sid, item: w.items.who, body: "Who owns the code?" });
    const [e] = ours(w, await sent("library.room.question_asked"));
    expect(e).toMatchObject({ subject: { roomId: w.roomId, spaceId: w.space.id }, data: { inviteeId: w.inviteeIds.willem } });
    expect(e!.subject.questionId).toMatch(/^rqn_/);
    expect(JSON.stringify(e)).not.toContain("owns the code");
  });
});

describe("library.share.opened", () => {
  it("is said a share's first outside open, then at most once a day", async () => {
    const made = await createShare(db(), w.owner, w.doc, { kind: "link", version: 1, expiresInDays: null, password: null, verify: false, label: null });
    if (!made.ok) throw new Error(made.message);
    const [share] = await db().select().from(shares).where(eq(shares.id, made.shareId));
    const open = async (now: Date) => {
      await emitShareOpened(db(), { share: share!, version: 1, now });
      await logView(db(), { organisationId: share!.organisationId, shareId: share!.id, version: 1, userAgent: null });
    };
    await open(new Date());
    await open(new Date());
    expect(ours(w, await sent("library.share.opened"))).toEqual([expect.objectContaining({ subject: { shareId: share!.id, pageId: w.doc }, data: { kind: "link", version: 1 } })]);
    await open(new Date(Date.now() + 25 * HOUR));
    expect(ours(w, await sent("library.share.opened"))).toHaveLength(2);
  });
});

describe("the delivery lane posts them to Admin", () => {
  it("signs a batch with Library's feed secret, marks what Admin took as posted, and keeps what it refused waiting", async () => {
    const seen: Array<{ url: string; signature: string | null; types: string[] }> = [];
    let status = 503;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { events: SuiteEvent[] };
      seen.push({ url, signature: new Headers(init.headers).get("x-codefox-signature"), types: body.events.map((e) => e.type) });
      return new Response("{}", { status });
    }) as unknown as typeof fetch;

    await flushSuiteEvents(db(), { fetchImpl });
    expect(seen[0]!.url).toBe(`${ADMIN.origin}/api/events`);
    expect(seen[0]!.signature).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect((await db().select().from(suiteEventOutbox)).every((r) => r.postedAt === null)).toBe(true); // refused: all still waiting

    status = 200;
    const r = await flushSuiteEvents(db(), { fetchImpl });
    expect(r!.posted).toBeGreaterThan(0);
    expect((await db().select().from(suiteEventOutbox)).every((row) => row.postedAt !== null)).toBe(true);
  });

  it("does nothing while Admin is not connected", async () => {
    config.current = null;
    expect(await flushSuiteEvents(db())).toBeNull();
  });
});
