/**
 * `set_space_sharing` (lib/mcp/tools.ts, docs/shares.md): a space's managers switch "allow outside
 * sharing" over MCP as on its settings screen, once per idempotency key; an editor, a reader and someone
 * who cannot read the space are refused; an agent switches it off, never on, and only while a person manages beside it.
 */
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { McpToolResult } from "@codefox/shared/mcp/server.ts";
import { getDb } from "@/lib/db/client";
import { spaces, users } from "@/lib/db/schema";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import type { McpCtx } from "./auth";
import { handleMcpMessage } from "./server";
import { libraryToolset } from "./tools";

type Person = Awaited<ReturnType<typeof seedPerson>>;
const ctxOf = (p: Person, kind: "person" | "agent" = "person"): McpCtx => ({ user: { id: p.id, organisationId: p.organisationId, role: p.role, kind, name: p.name }, keyRef: "key_test", sessionId: "mcs_sharing" });

async function call(ctx: McpCtx, name: string, args: Record<string, unknown>): Promise<McpToolResult & { data: Record<string, unknown> }> {
  const res = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, ctx, libraryToolset);
  const result = res!.result as McpToolResult;
  return { ...result, data: (result.structuredContent ?? {}) as Record<string, unknown> };
}
const allowed = async (id: string) => (await getDb().select({ on: spaces.allowOutsideSharing }).from(spaces).where(eq(spaces.id, id)))[0]!.on;

describe("set_space_sharing", () => {
  it("is a manager's, kept once per key, and listed by list_spaces", async () => {
    const org = await seedOrg();
    const manager = await seedPerson(org);
    const editor = await seedPerson(org);
    const stranger = await seedPerson(org);
    const space = await seedSpace(org, { members: [[manager.id, "manage"], [editor.id, "edit"]] });
    const on = await call(ctxOf(manager), "set_space_sharing", { space: space.slug, allow_outside_sharing: true, idempotency_key: "k1" });
    expect(on.data).toMatchObject({ allow_outside_sharing: true, replayed: false });
    expect(await allowed(space.id)).toBe(true);
    expect((await call(ctxOf(manager), "set_space_sharing", { space: space.slug, allow_outside_sharing: true, idempotency_key: "k1" })).data).toMatchObject({ replayed: true });
    expect((await call(ctxOf(manager), "set_space_sharing", { space: space.slug, allow_outside_sharing: false, idempotency_key: "k1" })).isError).toBe(true);
    const listed = (await call(ctxOf(manager), "list_spaces", {})).data.spaces as Array<{ id: string; allow_outside_sharing: boolean }>;
    expect(listed.find((s) => s.id === space.id)?.allow_outside_sharing).toBe(true);

    const byEditor = await call(ctxOf(editor), "set_space_sharing", { space: space.id, allow_outside_sharing: false, idempotency_key: "k2" });
    expect(byEditor.isError).toBe(true);
    expect(JSON.stringify(byEditor)).toContain("Only the people managing this space");
    expect((await call(ctxOf(stranger), "set_space_sharing", { space: space.id, allow_outside_sharing: false, idempotency_key: "k3" })).data).toMatchObject({ error: "not-found" });
    expect(await allowed(space.id)).toBe(true);
  });

  it("an agent switches it off, never on, and only while a person manages the space beside it", async () => {
    const org = await seedOrg();
    const owner = await seedPerson(org, { name: "Bea Marlow" });
    const second = await seedPerson(org, { name: "Theo Grant" });
    const agent = await seedPerson(org, { kind: "agent" });
    await getDb().update(users).set({ ownerUserId: owner.id }).where(eq(users.id, agent.id));
    const space = await seedSpace(org, { members: [[agent.id, "manage"], [owner.id, "manage"], [second.id, "manage"]] });

    // On is a person's: refused, naming the people who manage the space, and nothing is kept for the key.
    const on = await call(ctxOf(agent, "agent"), "set_space_sharing", { space: space.id, allow_outside_sharing: true, idempotency_key: "a1" });
    expect(on.isError).toBe(true);
    expect(on.data).toMatchObject({ error: "forbidden", managers: ["Bea Marlow", "Theo Grant"] });
    expect(on.data.message).toContain("Ask Bea Marlow or Theo Grant, who manage this space");
    expect(await allowed(space.id)).toBe(false);

    // Off is the agent's too.
    expect((await call(ctxOf(owner), "set_space_sharing", { space: space.id, allow_outside_sharing: true, idempotency_key: "p1" })).data).toMatchObject({ allow_outside_sharing: true });
    expect((await call(ctxOf(agent, "agent"), "set_space_sharing", { space: space.id, allow_outside_sharing: false, idempotency_key: "a1" })).data).toMatchObject({ allow_outside_sharing: false, replayed: false });
    expect(await allowed(space.id)).toBe(false);

    // With no person managing beside it, not even off.
    expect((await call(ctxOf(owner), "set_space_sharing", { space: space.id, allow_outside_sharing: true, idempotency_key: "p2" })).data).toMatchObject({ allow_outside_sharing: true });
    await getDb().update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, owner.id));
    await getDb().update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, second.id));
    expect((await call(ctxOf(agent, "agent"), "set_space_sharing", { space: space.id, allow_outside_sharing: false, idempotency_key: "a2" })).isError).toBe(true);
    expect(await allowed(space.id)).toBe(true);
    const alone = await call(ctxOf(agent, "agent"), "set_space_sharing", { space: space.id, allow_outside_sharing: true, idempotency_key: "a3" });
    expect(alone.data).toMatchObject({ error: "forbidden", managers: [] });
    expect(alone.data.message).toContain("a manager can add someone to manage it");
  });
});
