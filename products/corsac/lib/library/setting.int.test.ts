import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createApiKey, verifyBearer, type ApiKeyRow } from "@/lib/api/keys";
import { db } from "@/lib/db/client";
import { adminEvents, apiKeys, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { callTool } from "@/lib/mcp/tools";
import { getInstanceSettings, updateInstanceSettings } from "@/lib/settings";

/**
 * "Signed documents in Vulpes rooms go to" (0034): its default, and the
 * `set_library_room_delivery` MCP tool, which an admin alone may call and
 * which records each change as Settings does.
 */

const created: string[] = [];
let admin: ApiKeyRow;
let member: ApiKeyRow;

async function keyFor(role: "admin" | "member"): Promise<ApiKeyRow> {
  const id = newId("usr");
  await db.insert(users).values({ id, email: `lrd-${id}@test.local`, name: `Rooms ${role}`, role, passwordHash: "x" });
  created.push(id);
  const { key } = await createApiKey(db, { label: `lrd-${role}`, createdBy: id });
  const verified = await verifyBearer(db, key);
  if (!verified.ok) throw new Error("fresh key did not verify");
  return verified.row;
}

const text = (r: { content: { text?: string }[] }) => r.content.map((c) => c.text ?? "").join("\n");
const json = (r: { content: { text?: string }[] }) => JSON.parse(r.content[0]!.text!) as Record<string, unknown>;

beforeAll(async () => {
  admin = await keyFor("admin");
  member = await keyFor("member");
});

afterAll(async () => {
  await updateInstanceSettings(db, { libraryRoomDelivery: "recipients" });
  await db.delete(adminEvents).where(inArray(adminEvents.actorUserId, created));
  await db.delete(apiKeys).where(inArray(apiKeys.createdBy, created));
  await db.delete(users).where(inArray(users.id, created));
});

describe("who signed documents in Vulpes rooms go to", () => {
  it("defaults to the document's own recipients", async () => {
    const [row] = await db.execute<{ column_default: string }>(
      sql`select column_default from information_schema.columns where table_name = 'instance_settings' and column_name = 'library_room_delivery'`,
    );
    expect(row!.column_default).toBe("'recipients'::text");
  });

  it("is a manager's to set over MCP, and each change is recorded", async () => {
    await updateInstanceSettings(db, { libraryRoomDelivery: "recipients" });
    const res = await callTool(admin, "set_library_room_delivery", { delivery: "never" });
    expect(res.isError).toBeFalsy();
    expect(json(res)).toMatchObject({ delivery: "never", previous: "recipients", changed: true });
    expect((await getInstanceSettings(db)).libraryRoomDelivery).toBe("never");
    const events = await db
      .select()
      .from(adminEvents)
      .where(and(eq(adminEvents.actorUserId, admin.createdBy), eq(adminEvents.action, "library_room_delivery.set")));
    expect(events.map((e) => e.detail)).toEqual([{ from: "recipients", to: "never" }]);

    // A repeat changes nothing and records nothing.
    expect(json(await callTool(admin, "set_library_room_delivery", { delivery: "never" }))).toMatchObject({ changed: false });
    expect(
      await db.select().from(adminEvents).where(and(eq(adminEvents.actorUserId, admin.createdBy), eq(adminEvents.action, "library_room_delivery.set"))),
    ).toHaveLength(1);
  });

  it("refuses a member, and a choice that is not one of the three, changing nothing", async () => {
    await updateInstanceSettings(db, { libraryRoomDelivery: "recipients" });
    const denied = await callTool(member, "set_library_room_delivery", { delivery: "any_verified" });
    expect(denied.isError).toBe(true);
    expect(text(denied)).toContain("managers only");
    const bad = await callTool(admin, "set_library_room_delivery", { delivery: "everyone" });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toContain('"recipients", "any_verified", "never"');
    expect((await getInstanceSettings(db)).libraryRoomDelivery).toBe("recipients");
  });
});
