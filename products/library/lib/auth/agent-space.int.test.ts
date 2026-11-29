import { and, eq } from "drizzle-orm";
import { randomId } from "@codefox/shared/ids/index.ts";
import { describe, expect, it } from "vitest";
import type { McpToolResult } from "@codefox/shared/mcp/server.ts";
import { getDb } from "@/lib/db/client";
import { pages, spaceMembers, spaces, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { McpCtx } from "@/lib/mcp/auth";
import { handleMcpMessage } from "@/lib/mcp/server";
import { libraryToolset } from "@/lib/mcp/tools";
import { seedOrg, seedPerson } from "@/lib/test/shell-factories";
import { writePage } from "@/lib/write/write";
import { receiveMemberInvitation } from "./members";
import { ensurePersonalSpace } from "./provision";

/**
 * An agent's personal space (design §12): made when Admin provisions the agent,
 * private and its own, with the person who answers for it managing it beside it.
 */

const db = () => getDb();
const address = () => `decks-${randomId(6).toLowerCase()}@agents.codefox.test`;

async function canSave(user: { id: string; organisationId: string; role: "admin" | "member"; kind: "person" | "agent" }): Promise<Record<string, boolean>> {
  const ctx: McpCtx = { user: { ...user, name: "x" }, keyRef: "key_test", sessionId: `mcs_${randomId(8)}` };
  const res = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_spaces", arguments: {} } }, ctx, libraryToolset);
  const listed = ((res!.result as McpToolResult).structuredContent as { spaces: Array<{ id: string; can_save: boolean }> }).spaces;
  return Object.fromEntries(listed.map((s) => [s.id, s.can_save]));
}

describe("an agent's personal space", () => {
  it("exists once Admin has provisioned the agent: private, its own, the agent and its owner managing", async () => {
    const org = await seedOrg();
    const owner = await seedPerson(org, { name: "Ada Owner" });
    const email = address();
    const answer = await receiveMemberInvitation(db(), { email, name: "Decks", kind: "agent", ownerAppUserId: owner.id });
    expect(answer).toMatchObject({ status: "created" });
    const agentId = (answer as { externalUserId: string }).externalUserId;

    const [space] = await db().select().from(spaces).where(and(eq(spaces.ownerId, agentId), eq(spaces.kind, "personal")));
    expect(space).toMatchObject({ organisationId: org.id, name: "Decks", visibility: "private", createdBy: null });
    const members = await db().select({ userId: spaceMembers.userId, right: spaceMembers.spaceRight }).from(spaceMembers).where(eq(spaceMembers.spaceId, space!.id));
    expect(members.sort((a, b) => a.userId.localeCompare(b.userId))).toEqual(
      [{ userId: agentId, right: "manage" }, { userId: owner.id, right: "manage" }].sort((a, b) => a.userId.localeCompare(b.userId)),
    );

    // Sent again, it is the same agent, still with one personal space.
    expect(await receiveMemberInvitation(db(), { email, name: "Decks", kind: "agent", ownerAppUserId: owner.id })).toMatchObject({ status: "exists", externalUserId: agentId });
    expect(await db().select().from(spaces).where(and(eq(spaces.ownerId, agentId), eq(spaces.kind, "personal")))).toHaveLength(1);

    // The agent saves there directly, as anyone does in their own personal space.
    const pageId = newId("pge");
    await db().insert(pages).values({ id: pageId, organisationId: org.id, spaceId: space!.id, sortKey: "a0", kind: "doc", title: "Deck notes" });
    const saved = await writePage({ actor: { id: agentId, kind: "agent" }, organisationId: org.id, pageId, baseVersion: null, markdown: "Notes.\n", channel: "mcp", mcpSessionId: "mcs_agent", idempotencyKey: randomId() });
    expect(saved).toMatchObject({ ok: true, version: 1 });

    // Over MCP: the agent may save there; its owner reads and manages it, but their own Claude's saves land only in their own.
    const ownSpace = await ensurePersonalSpace(db(), owner);
    expect((await canSave({ id: agentId, organisationId: org.id, role: "member", kind: "agent" }))[space!.id]).toBe(true);
    const owners = await canSave({ ...owner, kind: "person" });
    expect(owners[space!.id]).toBe(false);
    expect(owners[ownSpace]).toBe(true);
  });

  it("is not made, nor the agent, when its owner is switched off: nobody would manage it", async () => {
    const org = await seedOrg();
    const owner = await seedPerson(org, { deactivated: true });
    const email = address();
    expect(await receiveMemberInvitation(db(), { email, name: "Decks", kind: "agent", ownerAppUserId: owner.id })).toEqual({ error: "owner_unknown" });
    expect(await db().select().from(users).where(eq(users.email, email))).toEqual([]);
  });
});
