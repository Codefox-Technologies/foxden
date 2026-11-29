import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { seedPerson } from "@/lib/test/shell-factories";
import { seedRoomWorld, type RoomWorld } from "@/lib/test/rooms";
import { roomFacts } from "./builder";
import { addItem } from "./items";
import { OPEN_JOINS_WORDS } from "./open-link-limit";
import { createRoom, publishRoom, roomById } from "./rooms";

/**
 * The Share panel's "New people an hour" (0099), as its screen calls it (`setOpenJoinsAction`): the number is saved
 * for whoever manages the room and said back in words, a number outside the bounds is refused under the field in
 * words, and someone who does not manage the room changes nothing.
 */
const who = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/require", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/require")>()),
  requireActionUser: async () => {
    if (!who.user) throw new Error("unauthorized");
    return who.user;
  },
}));

const { setOpenJoinsAction } = await import("@/app/(app)/rooms/[id]/publish-actions");
const db = () => getDb();
let w: RoomWorld;
let roomId: string;
const stored = async () => (await roomById(db(), roomId))!.openJoinsHourly;

beforeEach(async () => {
  w = await seedRoomWorld();
  roomId = await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "deal", name: "Apex: the proposal", preparedFor: null });
  await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest" });
  await publishRoom(db(), w.owner, roomId, "open", await roomFacts(db(), (await roomById(db(), roomId))!));
  who.user = w.owner;
});

describe("the Share panel's new people an hour", () => {
  it("saves the number picked or typed, and says it back", async () => {
    expect(await setOpenJoinsAction(roomId, "25")).toEqual({ ok: true, hourly: 25, notice: "Saved. The room's link now lets in 25 new people an hour." });
    expect(await stored()).toBe(25);
    expect(await setOpenJoinsAction(roomId, 1)).toMatchObject({ ok: true, hourly: 1, notice: "Saved. The room's link now lets in 1 new person an hour." });
    expect(await stored()).toBe(1);
  });

  it("refuses a number outside 1 to 500 in words, and keeps what was there", async () => {
    await setOpenJoinsAction(roomId, 100);
    for (const bad of ["0", "501", "2.5", "many", ""]) {
      const said = await setOpenJoinsAction(roomId, bad);
      expect(said.ok, bad).toBeUndefined();
      expect(said.error, bad).toBe(OPEN_JOINS_WORDS.bounds);
    }
    expect(await stored()).toBe(100);
  });

  it("changes nothing for someone who does not manage the room, or who is signed out", async () => {
    who.user = await seedPerson(w.org);
    expect((await setOpenJoinsAction(roomId, 25)).error).toBeTruthy();
    who.user = null;
    expect((await setOpenJoinsAction(roomId, 25)).error).toBeTruthy();
    expect(await stored()).toBeNull();
  });
});
