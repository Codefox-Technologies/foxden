import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { dayIn } from "@codefox/shared/contracts/today.ts";
import { answers } from "@codefox/shared/suite/door.ts";
import { workMake, workPlaces, type WorkMakeAsk } from "@codefox/shared/suite/work-messages.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";
import { createTestDatabase } from "../tests/pg";
import { actionItemId } from "./action-items";
import type { ActionItem, InvitedAttendee, Meeting } from "./types";

/** Goes on the board as the person pressing, once each, and its tick follows from there. */
vi.mock("server-only", () => ({}));

const SECRET = "arctic-sechura-secret-0123456789abcdef01";
Object.assign(process.env, { ARCTIC_SECHURA_SECRET: SECRET, SECHURA_ORIGIN: "https://work.test.invalid", APP_URL: "https://meet.test.invalid" });
const testDb = await createTestDatabase();
const db = await import("./db");
const { noteItemFinished, placesForMeeting, putOnBoard, workOfMeeting } = await import("./work");
const { meetingsToday } = await import("./today");
const { itemsOnBoard } = await import("./on-boards");
const { actionItemsForFennec } = await import("./fennec-action-items");
await db.applySchema();
const sql = db.getDb()!;
afterAll(() => testDb.drop());

const as = (who: string) => ({ userId: `u_${who}`, orgId: "org_acme", email: `${who}@acme.test`, role: "member" as const });
const agreed = (text: string, over: Partial<ActionItem> = {}): ActionItem => ({ id: actionItemId(text), text, owner: "ada", ownerEmail: "ada@acme.test", due: "2026-12-20", done: false, ...over });
const DECK = agreed("Send the deck");
const ROOM = agreed("Book the room", { owner: "Sam", ownerEmail: undefined, due: undefined });
const OLD = agreed("Already done", { done: true });
const invited: InvitedAttendee[] = [
  { email: "ada@acme.test", displayName: "ada", responseStatus: "accepted", isOrgMember: true },
  { email: "Priya@Client.example", displayName: "Priya", responseStatus: "accepted", isOrgMember: false },
];
let asked: WorkMakeAsk[];
let answersLeft: number;
const sechura = standInDoor("sechura", SECRET, [
  answers(workPlaces, (ask) => ({ state: "found" as const, boards: [{ id: "brd_1", name: ask.client.emails.join() }], suggested: "brd_1" })),
  answers(workMake, (ask) => {
    if (answersLeft-- <= 0) return new Response("down", { status: 502 });
    asked.push(ask);
    const id = `rec-${ask.key}`;
    return { state: "made" as const, item: { id, title: ask.title, board: "Kickoff", stage: "To do", done: false, due: ask.due ?? null, people: ask.owner?.email ? ["Ada"] : [], url: `https://work.test.invalid/records/${id}` } };
  }),
]);
const put = (items = [DECK.id, ROOM.id, OLD.id], who = as("ada"), fetchImpl = sechura) => putOnBoard(who, "m_kickoff", { boardId: "brd_1", itemIds: items }, { fetchImpl });
const ticks = async () => Object.fromEntries((await db.getMeetingById("m_kickoff"))!.summary!.actionItems.map((a) => [a.text, a.done]));

beforeAll(async () => {
  await sql`insert into organizations (id, domain, name) values ('org_acme', 'acme.test', 'Acme')`;
  for (const who of ["ada", "eve"]) await sql`insert into users (id, email, name, org_id, role) values (${`u_${who}`}, ${`${who}@acme.test`}, ${who}, 'org_acme', 'member')`;
});
beforeEach(async () => {
  asked = [];
  answersLeft = 99;
  await sql`delete from meetings`;
  await db.upsertMeeting({
    id: "m_kickoff", orgId: "org_acme", createdBy: "u_ada", title: "Secret merger", platform: "google_meet", meetingUrl: "https://meet.google.com/abc", botId: null, startedAt: "2026-12-10T09:00:00.000Z",
    durationSec: 0, status: "done", participants: [], rawNotes: "", enhancedNotes: null, transcript: [], visibility: "private", invitedAttendees: invited,
    summary: { tldr: "", decisions: [], topics: [], actionItems: [DECK, ROOM, OLD] },
  } as unknown as Meeting);
});

describe("putting them on a board", () => {
  it("sends each open item once, with its owner and day, and never the meeting's title", async () => {
    expect(await placesForMeeting(as("ada"), "m_kickoff", { fetchImpl: sechura })).toMatchObject({ suggested: "brd_1", boards: [{ name: "priya@client.example" }] });
    expect(await put()).toEqual({ added: 2 });
    expect(asked).toMatchObject([
      { viewerEmail: "ada@acme.test", title: "Send the deck", key: DECK.id, owner: { name: "ada", email: "ada@acme.test" }, due: "2026-12-20", source: { id: "m_kickoff", url: "https://meet.test.invalid/?meeting=m_kickoff" } },
      { title: "Book the room", owner: { name: "Sam", email: null }, due: null },
    ]);
    expect(JSON.stringify(asked)).not.toMatch(/merger/i);
    expect(await put()).toEqual({ added: 0 });
    expect(await workOfMeeting(as("ada"), "m_kickoff")).toEqual({ linked: true, items: { [DECK.id]: { url: `https://work.test.invalid/records/rec-${DECK.id}` }, [ROOM.id]: { url: `https://work.test.invalid/records/rec-${ROOM.id}` } } });
  });

  it("keeps what was made when Sechura stops half way, and goes on from there", async () => {
    answersLeft = 1;
    expect(await put()).toMatchObject({ status: 502 });
    expect((await itemsOnBoard("m_kickoff")).size).toBe(1);
    answersLeft = 99;
    expect(await put()).toEqual({ added: 1 });
  });

  it("is closed to a colleague who may not open the meeting", async () => {
    expect(await put(undefined, as("eve"))).toMatchObject({ status: 404 });
    expect(await placesForMeeting(as("eve"), "m_kickoff", { fetchImpl: sechura })).toMatchObject({ status: 404 });
    expect(await workOfMeeting(as("eve"), "m_kickoff")).toMatchObject({ status: 404 });
    expect(asked).toEqual([]);
  });
});

describe("from then on", () => {
  it("is ticked and unticked as Sechura says, and nothing else is", async () => {
    await put();
    const said = { sourceId: "m_kickoff", itemId: `rec-${DECK.id}` };
    expect(await noteItemFinished({ ...said, done: true })).toEqual({ state: "noted" });
    expect(await ticks()).toEqual({ "Send the deck": true, "Book the room": false, "Already done": true });
    await noteItemFinished({ ...said, done: false });
    expect((await ticks())["Send the deck"]).toBe(false);
    expect(await noteItemFinished({ ...said, itemId: "rec-other", done: true })).toEqual({ state: "unknown" });
  });

  it("still follows after whoever put it there has left", async () => {
    await put([DECK.id]);
    await sql`update meeting_work set made_by = 'u_gone'`;
    expect(await noteItemFinished({ sourceId: "m_kickoff", itemId: `rec-${DECK.id}`, done: true })).toEqual({ state: "noted" });
  });

  it("is on Today once: from the board when that has its owner and day, else still from the meeting", async () => {
    const today = async () => (await meetingsToday({ user: "u_ada", day: dayIn("UTC", new Date("2026-12-22T12:00:00Z")) })).items.map((i) => i.title);
    expect(await today()).toEqual(["Send the deck"]);
    await put([DECK.id]);
    expect(await today()).toEqual([]);
    await sql`update meeting_work set carried = false`;
    expect(await today()).toEqual(["Send the deck"]);
  });

  it("tells Fennec it is on a board, so no task is offered beside it", async () => {
    await put([DECK.id]);
    const meeting = { ...(await db.getMeetingById("m_kickoff"))!, visibility: "org" as const };
    expect(actionItemsForFennec(meeting, await itemsOnBoard("m_kickoff"))!.map((i) => [i.text, i.onBoard])).toEqual([["Send the deck", true], ["Book the room", undefined], ["Already done", undefined]]);
  });
});
