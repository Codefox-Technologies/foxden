import { beforeEach, describe, expect, it } from "vitest";
import { activityPageSchema, activityRequest } from "@codefox/shared/contracts/activity.ts";

/**
 * What Admin's Activity log reads from Pampas: an `mcp` row names the Pampas user the gateway
 * spoke for (`mcpActor`), so it is a person or an agent, never a key.
 */
process.env.CODEFOX_AUTH_ORIGIN = "https://admin.suite.test";
const SECRET = "f".repeat(40);
process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;

const { GET } = await import("./route");
const { db } = await import("@/lib/db/client");
const { users } = await import("@/lib/db/schema");
const { writeAudit } = await import("@/lib/audit/write");
const { resetDb } = await import("@/lib/test/db");

beforeEach(async () => {
  await resetDb();
});

describe("GET /api/admin/activity", () => {
  it("reports an mcp row as its user's kind, person or agent, and a key as a key", async () => {
    await db.insert(users).values([
      { id: "usr_person", email: "person@example.test", name: "Person", kind: "person" },
      { id: "usr_agent", email: "agent@agents.example.test", name: "Agent", kind: "agent" },
    ]);
    await writeAudit(db, { actor: { type: "mcp", id: "usr_person" }, action: "form.publish", targetType: "form", targetId: "frm_1" });
    await writeAudit(db, { actor: { type: "mcp", id: "usr_agent" }, action: "form.publish", targetType: "form", targetId: "frm_2" });
    await writeAudit(db, { actor: { type: "mcp", id: "usr_gone" }, action: "form.publish", targetType: "form", targetId: "frm_3" });
    await writeAudit(db, { actor: { type: "apiKey", id: "key_1" }, action: "form.publish", targetType: "form", targetId: "frm_4" });
    await writeAudit(db, { actor: { type: "user", id: "usr_agent" }, action: "form.publish", targetType: "form", targetId: "frm_5" });

    const { url, headers } = activityRequest("http://localhost", SECRET, null);
    const res = await GET(new Request(url, { headers }));
    expect(res.status).toBe(200);
    const page = activityPageSchema.parse(await res.json());
    const bySubject = Object.fromEntries(page.entries.map((e) => [e.subject.id, e.actor]));
    expect(bySubject).toEqual({
      frm_1: { kind: "person", ref: "usr_person" },
      frm_2: { kind: "agent", ref: "usr_agent" },
      frm_3: { kind: "key", ref: "usr_gone" },
      frm_4: { kind: "key", ref: "key_1" },
      frm_5: { kind: "person", ref: "usr_agent" },
    });
  });
});
