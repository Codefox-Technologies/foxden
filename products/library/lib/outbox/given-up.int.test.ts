import { and, eq, like } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { inboxNotices, invitees, jobOutbox, renders } from "@/lib/db/schema";
import { failAbandoned, requestRender } from "@/lib/render/jobs";
import { invite, sendInvitations } from "@/lib/rooms/invitees";
import { createRoom } from "@/lib/rooms/rooms";
import { createShare } from "@/lib/shares/write";
import { setAllowOutsideSharing } from "@/lib/spaces/write";
import { asBefore0096, seedRoomWorld, type RoomWorld } from "@/lib/test/rooms";
import { deliver, dueNow, stand, type Stand } from "@/lib/test/visits";
import { HANDLERS } from "./handlers";
import { createDeliveryLanes } from "./worker";

vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_test_not_a_key";
  process.env.LIBRARY_EMAIL_FROM = "Library <library@example.test>";
  process.env.LIBRARY_RENDERER_URL = "http://127.0.0.1:1";
});

const db = () => getDb();
let mail: Stand;
let slack: Stand;
let w: RoomWorld;
beforeAll(async () => void ([mail, slack] = await Promise.all([stand("resend"), stand("slack")])));
afterAll(async () => void (await Promise.all([mail.close(), slack.close()])));
beforeEach(async () => {
  await db().delete(jobOutbox);
  mail.failing = () => false;
  w = await seedRoomWorld();
});

/** Tries the one job of this kind until the lane gives up on it. */
async function giveUp(kind: string): Promise<void> {
  const [job] = await db().select().from(jobOutbox).where(and(eq(jobOutbox.kind, kind), eq(jobOutbox.status, "pending")));
  await db().update(jobOutbox).set({ maxAttempts: 2 }).where(eq(jobOutbox.id, job!.id));
  await deliver(mail, slack);
  expect(await told()).toEqual([]);
  await dueNow(job!.id);
  await deliver(mail, slack);
  expect((await db().select().from(jobOutbox).where(eq(jobOutbox.id, job!.id)))[0]!.status).toBe("dead");
}
const told = async () => (await db().select().from(inboxNotices).where(and(eq(inboxNotices.userId, w.owner.id), like(inboxNotices.title, "%did not%")))).map((n) => n.title);

describe("a mail that will not go out", () => {
  it("is no longer shown as sent, and the room's owner is told once", async () => {
    const roomId = await asBefore0096(await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "deal", name: "Apex", preparedFor: null }));
    mail.failing = (r) => !!r.to?.includes("willem@apex.test");
    const { inviteeId } = await invite(db(), w.owner, roomId, { name: "Willem", email: "willem@apex.test", send: true });
    await giveUp("library.deliver.email.room-invite");
    const sentAt = async () => (await db().select().from(invitees).where(eq(invitees.id, inviteeId)))[0]!.sentAt;
    expect(await sentAt()).toBeNull();
    expect(await told()).toEqual(["Willem's invitation to Apex did not go out"]);

    // Sent again, it is that send's outcome that counts.
    mail.failing = () => false;
    await sendInvitations(db(), w.owner, roomId, [inviteeId]);
    await deliver(mail, slack);
    expect(await sentAt()).not.toBeNull();
  });

  it("leaves an invitation sent again since as it is", async () => {
    const roomId = await asBefore0096(await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "deal", name: "Apex", preparedFor: null }));
    mail.failing = (r) => !!r.to?.includes("willem@apex.test");
    const { inviteeId } = await invite(db(), w.owner, roomId, { name: "Willem", email: "willem@apex.test", send: true });
    const [first] = await db().select().from(jobOutbox).where(eq(jobOutbox.kind, "library.deliver.email.room-invite"));
    await db().update(jobOutbox).set({ maxAttempts: 1 }).where(eq(jobOutbox.id, first!.id));
    await sendInvitations(db(), w.owner, roomId, [inviteeId]);
    await deliver(mail, slack);
    expect((await db().select().from(invitees).where(eq(invitees.id, inviteeId)))[0]!.sentAt).not.toBeNull();
    expect(await told()).toEqual([]);
  });

  it("tells whoever shared the page", async () => {
    await setAllowOutsideSharing(db(), w.owner, w.space.id, true);
    const made = await createShare(db(), w.owner, w.doc, { kind: "email", email: "zia@apex.test", version: 1, expiresInDays: null });
    expect(made).toMatchObject({ ok: true });
    mail.failing = (r) => !!r.to?.includes("zia@apex.test");
    await giveUp("library.deliver.email.share");
    expect(await told()).toEqual(["The link to Working with us did not reach zia@apex.test"]);
  });
});

it("a PDF whose job is over is failed, and can be asked for again", async () => {
  const asked = await requestRender(db(), { viewer: w.owner, pageId: w.doc });
  if (!asked.ok) throw new Error(asked.message);
  expect(await failAbandoned(db())).toBe(0);
  await db().update(jobOutbox).set({ status: "dead" }).where(eq(jobOutbox.idempotencyKey, `render:${asked.render.id}`));
  expect(await failAbandoned(db())).toBe(1);
  expect((await db().select().from(renders).where(eq(renders.id, asked.render.id)))[0]).toMatchObject({ status: "failed", error: "refused" });
  const again = await requestRender(db(), { viewer: w.owner, pageId: w.doc });
  expect(again).toMatchObject({ ok: true, again: false, render: { status: "queued" } });
});

it("the brain's work has a lane of its own, and every kind is in one lane", () => {
  const lanes = createDeliveryLanes(db());
  const of = (kind: string) => lanes.filter((l) => l.kinds.includes(kind));
  for (const kind of HANDLERS.flatMap((m) => Object.keys(m.jobs))) expect(of(kind), kind).toHaveLength(1);
  const codes = of("library.deliver.email.room-code")[0]!;
  expect(codes.kinds).toContain("library.deliver.email.code");
  expect(codes.kinds.filter((k) => k.startsWith("library.deliver.brain."))).toEqual([]);
});
