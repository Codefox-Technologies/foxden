/** The day a room closes ends where the organisation is, not in UTC; a room set before that keeps its moment. */
import { eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { noticeDefaults, rooms } from "@/lib/db/schema";
import { asBefore0096, seedRoomWorld, type RoomWorld } from "@/lib/test/rooms";
import { closingDay } from "./closing";
import { createRoom, updateRoomSettings } from "./rooms";
import { roomClosed } from "./visitor";

const db = () => getDb();
let w: RoomWorld;
let roomId: string;
const room = async () => (await db().select().from(rooms).where(eq(rooms.id, roomId)))[0]!;
const inZone = (timeZone: string) => db().insert(noticeDefaults).values({ organisationId: w.org.id, timeZone, updatedBy: w.owner.id }).onConflictDoUpdate({ target: noticeDefaults.organisationId, set: { timeZone } });

beforeEach(async () => {
  w = await seedRoomWorld();
  roomId = await asBefore0096(await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "deal", name: "Apex", preparedFor: null }));
  await db().update(rooms).set({ expiresAt: null }).where(eq(rooms.id, roomId));
});

it("ends the day in the organisation's time zone, so closing today in the evening leaves the room open", async () => {
  await inZone("America/New_York");
  const evening = new Date("2026-12-31T01:00:00Z"); // 20:00 on the 30th in New York
  await updateRoomSettings(db(), w.owner, roomId, { expiresOn: "2026-12-30" }, evening);
  expect((await room()).expiresAt?.toISOString()).toBe("2026-12-31T04:59:59.999Z");
  expect(roomClosed(await room(), evening)).toBe(false);
  expect(closingDay((await room()).expiresAt!, "America/New_York")).toBe("2026-12-30");
});

it("leaves the moment of a room set before alone, and shows it on the day that was chosen", async () => {
  await inZone("Africa/Johannesburg");
  const old = new Date("2026-12-30T23:59:59.999Z");
  await db().update(rooms).set({ expiresAt: old }).where(eq(rooms.id, roomId));
  expect(closingDay(old, "Africa/Johannesburg")).toBe("2026-12-30");
  await updateRoomSettings(db(), w.owner, roomId, { expiresOn: "2026-12-30", preparedFor: "Apex" }, new Date("2026-12-01T00:00:00Z"));
  expect(await room()).toMatchObject({ expiresAt: old, preparedFor: "Apex" });
});
