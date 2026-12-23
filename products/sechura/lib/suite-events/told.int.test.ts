import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { validateSuiteEvent, type SuiteEvent, type SuiteEventBatch } from "@codefox/shared/contracts/suite-events.ts";
import { answers } from "@codefox/shared/suite/door.ts";
import { eventsTell } from "@codefox/shared/suite/to-admin-messages.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";
import { archiveRecord, createRecord, moveRecordStage, updateRecord } from "@/lib/core/records/commands";
import type { Id } from "@/lib/core/types";
import { rows } from "@/lib/db/tx";
import { resetDb } from "@/lib/test/db";
import { setEnv } from "@/lib/test/env";
import { makeBoard, makeStatus, makeType, read, run, seedWorkspace, type Seed } from "@/lib/test/factories";
import { registerAppWriteHooks } from "@/lib/write-hooks";
import { sweepLateItems } from "./late";
import { flushSuiteEvents } from "./producer";

const ADMIN = "https://admin.test.invalid";
const SECRET = "sechura-feed-secret-0123456789abcdef0123";
/** The connection is read once per process, so a test takes it away here. */
const alone = vi.hoisted(() => ({ on: false }));
vi.mock("./subscribe", async (real) => {
  const actual = await real<typeof import("./subscribe")>();
  return { ...actual, adminPeer: () => (alone.on ? null : actual.adminPeer()) };
});
afterAll(setEnv({ CODEFOX_AUTH_ORIGIN: ADMIN, CODEFOX_AUTH_FEED_SECRET: SECRET, CODEFOX_APEX: undefined }));

const NOON = new Date("2026-12-23T12:00:00Z");
let seed: Seed;
let boards: Record<"open" | "quiet" | "managers", Id>;
const waiting = () => read((tx) => rows<{ id: string; event: SuiteEvent; posted: boolean }>(tx, sql`SELECT id, event, posted_at IS NOT NULL AS posted FROM suite_event_outbox ORDER BY created_at, id`));
const told = async () => (await waiting()).map(({ event }) => [event.type, event.subject.itemId, event.subject.boardId]);
const make = (title: string, due: string | null = null, board = "open", status?: string) =>
  run(seed.admin, (ctx) => createRecord(ctx, { board, title, values: { ...(due ? { due } : {}), ...(status ? { status } : {}) } }));
const move = (recordId: Id, stage: string) => run(seed.admin, (ctx) => moveRecordStage(ctx, { recordId, statusField: "status", stage }));

beforeAll(() => registerAppWriteHooks());
beforeEach(async () => {
  await resetDb();
  seed = await seedWorkspace();
  const type = await makeType(seed, "task", "TSK", [{ key: "due", name: "Due", type: "date" }]);
  await makeStatus(seed, type.id, "status", [{ key: "todo" }, { key: "done", category: "done" }, { key: "dropped", category: "cancelled" }]);
  boards = { open: (await makeBoard(seed, type.id, "open")).id, quiet: (await makeBoard(seed, type.id, "quiet", { visibility: "private" })).id, managers: (await makeBoard(seed, type.id, "managers", { visibility: "admins" })).id };
});

describe("an item done", () => {
  it("is told when its status moves into a done one, again after it was reopened, and for nothing else", async () => {
    const a = await make("A secret title");
    await run(seed.admin, (ctx) => updateRecord(ctx, { recordId: a.id, title: "Another title" }));
    await move(a.id, "dropped");
    expect(await told()).toEqual([]);
    await move(a.id, "done");
    await run(seed.admin, (ctx) => updateRecord(ctx, { recordId: a.id, title: "Still done" }));
    expect(await told()).toEqual([["sechura.item.done", a.id, boards.open]]);
    await move(a.id, "todo");
    await move(a.id, "done");
    expect((await told()).length).toBe(2);
    const events = await waiting();
    for (const { event } of events) expect(validateSuiteEvent(event)).toMatchObject({ ok: true });
    expect(JSON.stringify(events)).not.toMatch(/title|Still done/i);
  });

  it("is not told of a private board or a managers' one, of one made finished, or while Admin is not connected", async () => {
    await move((await make("Private", null, "quiet")).id, "done");
    await move((await make("Managers", null, "managers")).id, "done");
    await make("Brought in", null, "open", "done");
    alone.on = true;
    await move((await make("Alone")).id, "done");
    expect(await sweepLateItems(NOON)).toBe(0);
    alone.on = false;
    expect(await told()).toEqual([]);
  });

  it("goes with the change it is about: one that is undone by an error tells nothing", async () => {
    const a = await make("Rolled back");
    await expect(run(seed.admin, async (ctx) => { await moveRecordStage(ctx, { recordId: a.id, statusField: "status", stage: "done" }); throw new Error("no"); })).rejects.toThrow("no");
    expect(await told()).toEqual([]);
  });
});

describe("an item late", () => {
  it("is told once its due day has passed unfinished, once for each due day", async () => {
    const late = await make("Late", "2026-12-22");
    const finished = await make("Finished", "2026-12-22");
    await move(finished.id, "done");
    const dropped = await make("Dropped", "2026-12-22");
    await move(dropped.id, "dropped");
    const archived = await make("Archived", "2026-12-22");
    await run(seed.admin, (ctx) => archiveRecord(ctx, { recordId: archived.id }));
    for (const [title, due, board] of [["Today", "2026-12-23", "open"], ["Old", "2026-12-10", "open"], ["Private", "2026-12-22", "quiet"], ["Managers", "2026-12-22", "managers"], ["No date", null, "open"]] as const) await make(title, due, board);

    expect(await sweepLateItems(NOON)).toBe(1);
    expect(await sweepLateItems(NOON)).toBe(0);
    const lateOnes = async () => (await told()).filter(([type]) => type === "sechura.item.late");
    expect(await lateOnes()).toEqual([["sechura.item.late", late.id, boards.open]]);
    // Posted, it is still remembered; moved to a later day and missed again, it is told again.
    await flushSuiteEvents({ fetchImpl: async () => Response.json({ ok: true }) });
    expect(await sweepLateItems(NOON)).toBe(0);
    await run(seed.admin, (ctx) => updateRecord(ctx, { recordId: late.id, set: { due: "2026-12-24" } }));
    expect(await sweepLateItems(NOON)).toBe(0);
    expect(await sweepLateItems(new Date("2026-12-25T12:00:00Z"))).toBe(2); // And what was due on the 23rd
    expect((await lateOnes()).filter(([, id]) => id === late.id).length).toBe(2);
  });
});

it("tells more late items than one transaction takes, all in one look", async () => {
  await run(seed.admin, async (ctx) => { for (let i = 0; i < 205; i++) await createRecord(ctx, { board: "open", title: `Late ${i}`, values: { due: "2026-12-22" } }); });
  expect(await sweepLateItems(NOON)).toBe(205);
  expect(await sweepLateItems(NOON)).toBe(0);
});

it("is told to Admin, stays while Admin is down, and is kept a week", async () => {
  const a = await make("Done");
  await move(a.id, "done");
  expect(await flushSuiteEvents({ fetchImpl: async () => { throw new TypeError("down"); } })).toBe(0);
  expect(await waiting()).toMatchObject([{ posted: false }]);
  const sent: SuiteEventBatch[] = [];
  const fetchImpl = standInDoor("management", SECRET, [answers(eventsTell, (batch) => (sent.push(batch), { inserted: 1 }))]);
  expect(await flushSuiteEvents({ fetchImpl })).toBe(1);
  expect(sent[0]!.events).toMatchObject([{ type: "sechura.item.done", product: "sechura", orgId: null, subject: { itemId: a.id } }]);
  expect(await flushSuiteEvents({ fetchImpl })).toBe(0);
  await flushSuiteEvents({ fetchImpl, now: new Date(Date.now() + 6 * 86_400_000) });
  expect((await waiting()).length).toBe(1);
  await flushSuiteEvents({ fetchImpl, now: new Date(Date.now() + 8 * 86_400_000) });
  expect((await waiting()).length).toBe(0);
});
