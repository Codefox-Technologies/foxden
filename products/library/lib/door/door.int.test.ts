/**
 * The client door. The attacks: an address nobody let in, an address somebody else typed at an open link, asking the
 * door who is a client, a code guessed or used twice, another client's person or room, and a browser still open after
 * its person was shut out.
 */
import { buildFennecCompanyEvent, buildFennecCompanyMerged } from "@codefox/shared/contracts/library-fennec.ts";
import { answers } from "@codefox/shared/suite/door.ts";
import { askerOf, standInDoor } from "@codefox/shared/testing/suite-door.ts";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.LIBRARY_FENNEC_SECRET = "library-fennec-pair-secret-0123456789abcdef";
  process.env.FENNEC_ORIGIN = "https://crm.test.invalid";
  process.env.FILES_SECRET_SECHURA = "library-sechura-files-secret-0123456789abcdef";
  process.env.SECHURA_ORIGIN = "https://work.test.invalid";
  process.env.RESEND_API_KEY = "re_test_0123456789abcdef";
  process.env.LIBRARY_EMAIL_FROM = "Library <library@example.test>";
});
const { doorEnded, doorLetIn, doorRead, doorShutOut } = await import("@codefox/shared/suite/client-door-messages.ts");
const { doorHandlers } = await import("@/lib/outbox/handlers/door");
const { getDb } = await import("@/lib/db/client");
const { audit, doorPeople, invitees, jobOutbox, shareCodes, spaces } = await import("@/lib/db/schema");
const { receiveFennec } = await import("@/lib/integrations/fennec/receive");
const { newId } = await import("@/lib/ids");
const { lintEmail } = await import("@codefox/shared/email/lint");
const { doorCodeMail, doorInviteMail } = await import("@/lib/outsiders/email");
const { openFromMail } = await import("@/lib/outsiders/secrets");
const { invite } = await import("@/lib/rooms/invitees");
const { createRoom } = await import("@/lib/rooms/rooms");
const { visitRoom } = await import("@/lib/rooms/visitor");
const { rooms } = await import("@/lib/db/schema");
const { readOutsideShares, stopOutsideShare } = await import("@/lib/shares/outside-shares");
const { asBefore0096, seedRoomWorld } = await import("@/lib/test/rooms");
const { askDoorCode, DOOR_DAYS, doorVisitor, enterDoor, leaveDoor } = await import("./session");
const { doorRooms, openDoorRoom } = await import("./rooms");
const { POST } = await import("@/app/api/suite/call/route");
const suite = askerOf(POST, "library", { fennec: process.env.LIBRARY_FENNEC_SECRET! });

const db = () => getDb();
let w: Awaited<ReturnType<typeof seedRoomWorld>>;
let company: { id: string; name: string };
let mona: { id: string; name: string; email: string };
let n = 0;
const by = { email: "ada@example.test", name: "Ada Lovelace" };

const letIn = async (who = mona, to = company) => {
  const said = await suite("fennec", doorLetIn, { orgId: w.org.id, company: to, contact: who, by });
  if (!said.ok || said.data.state !== "in") throw new Error(JSON.stringify(said));
  return said.data.person;
};
const shutOut = (personId: string, companyId = company.id) => suite("fennec", doorShutOut, { orgId: w.org.id, companyId, personId, by });
const codesTo = (email: string) => db().select().from(shareCodes).where(and(eq(shareCodes.email, email), eq(shareCodes.door, true)));
/** The code as the mail carries it. */
const mailed = async (codeId: string) => {
  const jobs = await db().select().from(jobOutbox).where(eq(jobOutbox.kind, "library.deliver.email.door-code"));
  const job = jobs.find((j) => (j.payload as { codeId: string }).codeId === codeId)!;
  return openFromMail((job.payload as { sealed: string }).sealed);
};
const newestCode = async (email: string) => mailed((await codesTo(email)).find((c) => !c.usedAt)!.id);
const signIn = async (email = mona.email, now = new Date()) => {
  await askDoorCode(db(), email, now);
  return (await enterDoor(db(), email, await newestCode(email), now))!.value;
};
const roomFor = async (email: string, name = "Welcome pack") => {
  const roomId = await asBefore0096(await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "deal", name, preparedFor: null }));
  return { roomId, ...(await invite(db(), w.owner, roomId, { name: "Mona", email, send: false })) };
};

beforeEach(async () => {
  w = await seedRoomWorld();
  const tag = `${Date.now().toString(36)}${++n}`;
  company = { id: `cmp_${tag}`, name: "Santini Tiles" };
  mona = { id: `con_${tag}`, name: "Mona Santini", email: `mona.${tag}@santini.test` };
  await db().update(spaces).set({ linkedRecordId: company.id }).where(eq(spaces.id, w.space.id));
});

it("its mails read as the suite's do, and name only the company", () => {
  const link = "https://clients.example.test/r/_c";
  for (const mail of [doorInviteMail({ to: mona.email, name: mona.name, by: by.name, organisation: "Hollin", link }), doorCodeMail({ to: mona.email, code: "123456", organisation: "Hollin", minutes: 10 })]) expect(lintEmail(mail)).toEqual([]);
});

describe("getting in", () => {
  it("somebody let in signs in with a code, for fourteen days on that browser", async () => {
    await letIn();
    const cookie = await signIn();
    expect(await doorVisitor(db(), cookie)).toMatchObject({ email: mona.email, organisationId: w.org.id, as: [{ companyName: "Santini Tiles" }] });
    const days = (d: number) => new Date(Date.now() + d * 86_400_000);
    expect(await doorVisitor(db(), cookie, days(DOOR_DAYS - 1))).not.toBeNull();
    expect(await doorVisitor(db(), cookie, days(DOOR_DAYS + 1))).toBeNull();
    await leaveDoor(db(), cookie);
    expect(await doorVisitor(db(), cookie)).toBeNull();
  });

  it("an address nobody let in gets no code, though it was typed at an open link or named on a room", async () => {
    await roomFor(mona.email);
    await askDoorCode(db(), mona.email);
    expect(await codesTo(mona.email)).toEqual([]);
    expect(await enterDoor(db(), mona.email, "123456")).toBeNull();
  });

  it("a code works once, stops after its tries, and is no other person's", async () => {
    await letIn();
    const other = await letIn({ id: "con_other", name: "Pia", email: `pia.${mona.email}` });
    await askDoorCode(db(), mona.email);
    const code = await newestCode(mona.email);
    await askDoorCode(db(), other.email);
    const theirs = await newestCode(other.email);
    if (theirs !== code) expect(await enterDoor(db(), other.email, code)).toBeNull();
    expect(await enterDoor(db(), mona.email, code)).not.toBeNull();
    expect(await enterDoor(db(), mona.email, code)).toBeNull();
    await askDoorCode(db(), mona.email);
    const next = await newestCode(mona.email);
    const wrong = next === "000000" ? "000001" : "000000";
    for (let i = 0; i < 20; i++) expect(await enterDoor(db(), mona.email, wrong)).toBeNull();
    expect(await enterDoor(db(), mona.email, next)).toBeNull();
  });

  it("asking again and again mails one address only so many codes, and holds nobody else up", async () => {
    await letIn();
    const pia = await letIn({ id: "con_pia", name: "Pia", email: `pia.${mona.email}` });
    for (let i = 0; i < 30; i++) await askDoorCode(db(), mona.email);
    expect((await codesTo(mona.email)).length).toBeLessThan(30);
    await askDoorCode(db(), pia.email);
    expect(await codesTo(pia.email)).toHaveLength(1);
  });
});

describe("what they find", () => {
  it("their own rooms, opened without a second code", async () => {
    await letIn();
    const mine = await roomFor(mona.email);
    await roomFor(`pia.${mona.email}`, "Somebody else's");
    const who = (await doorVisitor(db(), await signIn()))!;
    expect((await doorRooms(db(), who)).map((r) => [r.id, r.name])).toEqual([[mine.inviteeId, "Welcome pack"]]);
    const opened = (await openDoorRoom(db(), who, mine.inviteeId))!;
    const token = opened.path.split("/")[2]!;
    expect(mine.link).toContain(token);
    expect(opened.visit!.options.path).toBe(`/r/${token}`);
    expect(await visitRoom(db(), token, opened.visit!.value)).toMatchObject({ step: "open", invitee: { id: mine.inviteeId } });
    expect(await visitRoom(db(), token, undefined)).toMatchObject({ step: "verify" });
  });

  it("never somebody else's room, nor an invitation somebody made by typing the address", async () => {
    await letIn();
    const pias = await roomFor(`pia.${mona.email}`);
    const typed = await roomFor(mona.email);
    await db().update(invitees).set({ unverified: true }).where(eq(invitees.id, typed.inviteeId));
    const who = (await doorVisitor(db(), await signIn()))!;
    expect(await doorRooms(db(), who)).toEqual([]);
    expect(await openDoorRoom(db(), who, pias.inviteeId)).toBeNull();
    expect(await openDoorRoom(db(), who, typed.inviteeId)).toBeNull();
  });

  it("a room that asks on every visit still asks, and a closed one is not shown", async () => {
    await letIn();
    const strict = await roomFor(mona.email, "Strict");
    const closed = await roomFor(mona.email, "Closed");
    await db().update(rooms).set({ verifyEveryVisit: true }).where(eq(rooms.id, strict.roomId));
    await db().update(rooms).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(rooms.id, closed.roomId));
    const who = (await doorVisitor(db(), await signIn()))!;
    expect((await doorRooms(db(), who)).map((r) => r.name)).toEqual(["Strict"]);
    expect((await openDoorRoom(db(), who, strict.inviteeId))!.visit).toBeNull();
  });
});

describe("letting in and shutting out", () => {
  it("shutting out ends the open browser, the code on its way and every room of theirs", async () => {
    const person = await letIn();
    const mine = await roomFor(mona.email);
    const cookie = await signIn();
    const opened = (await openDoorRoom(db(), (await doorVisitor(db(), cookie))!, mine.inviteeId))!;
    const token = opened.path.split("/")[2]!;
    await askDoorCode(db(), mona.email);
    const waiting = await newestCode(mona.email);
    expect(await shutOut(person.id)).toMatchObject({ ok: true, data: { state: "out", rooms: 1, pages: 0 } });
    expect(await doorVisitor(db(), cookie)).toBeNull();
    expect(await enterDoor(db(), mona.email, waiting)).toBeNull();
    expect(await visitRoom(db(), token, opened.visit!.value)).toEqual({ step: "gone" });
    expect(await shutOut(person.id)).toMatchObject({ ok: true, data: { state: "already" } });
    // Let in again, the old browser stays out.
    await letIn();
    expect(await doorVisitor(db(), cookie)).toBeNull();
    const kept = await db().select({ action: audit.action }).from(audit).where(eq(audit.subjectId, person.id));
    expect(kept.map((a) => a.action).sort()).toEqual(["door.let_in", "door.shut_out"]);
  });

  it("somebody at two clients keeps the other, and only this client's rooms stop", async () => {
    const here = await letIn();
    await letIn(mona, { id: `${company.id}_b`, name: "Second client" });
    await roomFor(mona.email);
    const cookie = await signIn();
    expect(await shutOut(here.id)).toMatchObject({ data: { state: "out", rooms: 1 } });
    expect((await doorVisitor(db(), cookie))!.as.map((p) => p.companyName)).toEqual(["Second client"]);
  });

  it("tells the other apps of an end, unless the person is let in again by then", async () => {
    const run = async () => {
      const jobs = (await db().select().from(jobOutbox).where(eq(jobOutbox.kind, "library.deliver.door.ended"))).filter((j) => (j.payload as { email: string }).email === mona.email);
      const said: unknown[] = [];
      vi.stubGlobal("fetch", standInDoor("sechura", process.env.FILES_SECRET_SECHURA!, [answers(doorEnded, (ask) => (said.push(ask), { ended: 1 }))]));
      for (const job of jobs) await doorHandlers().jobs["library.deliver.door.ended"]!(job.payload as Record<string, unknown>, { db: db(), job } as never);
      vi.unstubAllGlobals();
      return said;
    };
    await shutOut((await letIn()).id);
    expect(await run()).toEqual([{ email: mona.email, companyId: company.id }]);
    await letIn();
    expect(await run()).toEqual([]);
  });

  it("refuses another client's person, an organisation that is not here and an app that may not ask", async () => {
    const person = await letIn();
    expect(await shutOut(person.id, "cmp_other")).toMatchObject({ ok: true, data: { state: "already" } });
    expect(await suite("fennec", doorRead, { orgId: "org_none_test", companyId: company.id })).toMatchObject({ ok: false, status: 403, error: "unknown_org" });
    expect(await suite("fennec", doorRead, { orgId: w.org.id, companyId: "cmp_other" })).toMatchObject({ ok: true, data: { people: [] } });
    expect(await suite("fennec", doorRead, { orgId: w.org.id, companyId: company.id })).toMatchObject({ ok: true, data: { mail: true, people: [{ id: person.id, by: "Ada Lovelace" }] } });
  });

  it("pressed twice lets in once and mails once", async () => {
    const [a, b] = [await letIn(), await letIn()];
    expect(b.id).toBe(a.id);
    const mails = (await db().select().from(jobOutbox).where(eq(jobOutbox.kind, "library.deliver.email.door-invite"))).filter((j) => (j.payload as { personId: string }).personId === a.id);
    expect(mails).toHaveLength(1);
  });

  it("follows a client merged in Fennec, closes with one deleted, and an Owner stops it from Admin", async () => {
    const event = (built: Parameters<typeof receiveFennec>[1]) => receiveFennec(db(), built);
    const told = (id: string) => ({ orgId: w.org.id, id: newId("job"), company: { id, name: "Santini Tiles" }, emittedAt: new Date() });
    const person = await letIn();
    const into = { id: `${company.id}_into`, name: "Santini Group" };
    expect(await event(buildFennecCompanyMerged({ ...told(company.id), into }))).toMatchObject({ ok: true });
    const cookie = await signIn();
    expect((await doorVisitor(db(), cookie))!.as).toMatchObject([{ id: person.id, companyId: into.id }]);
    expect((await readOutsideShares(db(), 500)).entries.find((e) => e.id === person.id)).toMatchObject({ kind: "client_door", title: "Mona Santini, Santini Group", people: 1 });
    expect(await event(buildFennecCompanyEvent({ ...told(into.id), type: "fennec.company.deleted" }))).toMatchObject({ ok: true });
    expect(await doorVisitor(db(), cookie)).toBeNull();
    const again = await letIn();
    const stop = { v: 1 as const, app: "library", kind: "client_door" as const, id: again.id, by: { email: "owner@example.test", name: "Olga" } };
    expect(await stopOutsideShare(db(), stop)).toBe("stopped");
    expect(await stopOutsideShare(db(), stop)).toBe("already");
    expect((await db().select().from(doorPeople).where(eq(doorPeople.id, again.id)))[0]!.shutOutBy).toBe("Olga");
  });
});
