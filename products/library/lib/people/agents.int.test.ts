/**
 * An agent identity made without Foxden Admin (build-phase §10 item 5): an admin's,
 * owned by them, with a personal space the two manage, and no key of its own (MCP reaches Library only through the
 * `codefox` gateway).
 */
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { mcpKeys, spaceMembers, spaces, users } from "@/lib/db/schema";
import { call, ctxOf } from "@/lib/mcp/test-calls";
import { seedOrg, seedPerson } from "@/lib/test/shell-factories";
import { addAgent } from "./agents";

describe("an agent a manager adds", () => {
  it("is the manager's, with its own personal space beside them, and no key", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const made = await addAgent(getDb(), admin, { name: "  Wiki   keeper " });
    expect(made.name).toBe("Wiki keeper");

    const [agent] = await getDb().select().from(users).where(eq(users.id, made.agentId));
    expect(agent).toMatchObject({ kind: "agent", ownerUserId: admin.id, role: "member", organisationId: org.id, name: "Wiki keeper" });
    expect(agent!.email).toMatch(new RegExp(`^wiki-keeper-[a-z0-9]{6}@agents\\.${org.domain.replace(/\./g, "\\.")}$`));
    const [space] = await getDb().select().from(spaces).where(and(eq(spaces.ownerId, made.agentId), eq(spaces.kind, "personal")));
    const managers = await getDb().select({ userId: spaceMembers.userId, right: spaceMembers.spaceRight }).from(spaceMembers).where(eq(spaceMembers.spaceId, space!.id));
    expect(managers).toEqual(expect.arrayContaining([{ userId: admin.id, right: "manage" }]));
    expect(await getDb().select().from(mcpKeys).where(eq(mcpKeys.userId, made.agentId))).toEqual([]);

    // Its own rights, as any agent's: its personal space is among what it reads.
    const listed = await call(ctxOf({ id: made.agentId, organisationId: org.id, kind: "agent" }), "list_spaces");
    expect((listed.data.spaces as Array<{ id: string }>).map((s) => s.id)).toContain(space!.id);
  });

  it("is a manager's to add, and needs a name", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const member = await seedPerson(org);
    await expect(addAgent(getDb(), member, { name: "Helper" })).rejects.toThrow("Only a manager can add an agent.");
    await expect(addAgent(getDb(), admin, { name: "   " })).rejects.toThrow(/Name the agent/);
    await expect(addAgent(getDb(), admin, { name: "x".repeat(81) })).rejects.toThrow(/at most 80/);
    const off = await seedPerson(org, { role: "admin", deactivated: true });
    await expect(addAgent(getDb(), off, { name: "Helper" })).rejects.toThrow("Only a manager can add an agent.");
  });
});
