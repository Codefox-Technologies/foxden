import { describe, expect, it } from "vitest";
import type { McpToolResult } from "@codefox/shared/mcp/server.ts";
import { getDb } from "@/lib/db/client";
import { pages } from "@/lib/db/schema";
import { versionHistory } from "@/lib/history/history";
import { newId } from "@/lib/ids";
import { createSpace } from "@/lib/spaces/write";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { writePage } from "@/lib/write/write";
import type { McpCtx } from "./auth";
import { handleMcpMessage } from "./server";
import { libraryToolset } from "./tools";

/**
 * Security review: MCP told a member what the screens keep from them. `create_space`'s
 * slug said whether a private space they cannot read already had that name, and `page_history` and
 * `read_page` told any reader which versions hold a credential, which the history screen tells only
 * the version's authors, the space's managers and the admins (`mayKnowFlag`, §16.4).
 */

type P = Awaited<ReturnType<typeof seedPerson>>;
const ctxOf = (p: P, kind: "person" | "agent" = "person"): McpCtx => ({
  user: { id: p.id, organisationId: p.organisationId, role: p.role, kind, name: p.name },
  keyRef: "key_test",
  sessionId: `mcs_${newId("usr").slice(4)}`,
});

async function call(ctx: McpCtx, name: string, args: Record<string, unknown> = {}) {
  const res = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, ctx, libraryToolset);
  const result = res!.result as McpToolResult;
  return { ...result, data: (result.structuredContent ?? {}) as Record<string, any> };
}

describe("create_space's slug", () => {
  it("answers alike whether or not a private space the member cannot read has that name", async () => {
    const org = await seedOrg();
    const owner = await seedPerson(org);
    const member = await seedPerson(org);
    await createSpace(getDb(), { id: owner.id, organisationId: org.id, role: "member" }, { name: "Project Nightjar", kind: "team", visibility: "private" });
    const listed = await call(ctxOf(member), "list_spaces");
    expect(listed.data.spaces.map((s: { name: string }) => s.name)).not.toContain("Project Nightjar");

    const probe = await call(ctxOf(member), "create_space", { name: "Project Nightjar", idempotency_key: newId("job") });
    const control = await call(ctxOf(member), "create_space", { name: "Project Kestrel", idempotency_key: newId("job") });
    expect(probe.data.space.slug).toMatch(/^project-nightjar-[a-z0-9]{4}$/);
    expect(control.data.space.slug).toMatch(/^project-kestrel-[a-z0-9]{4}$/);
  });
});

describe("a version's credential flag over MCP", () => {
  async function flaggedPage() {
    const org = await seedOrg();
    const author = await seedPerson(org);
    const reader = await seedPerson(org);
    const admin = await seedPerson(org, { role: "admin" });
    const space = await seedSpace(org, { visibility: "org", members: [[author.id, "edit"]] });
    const pageId = newId("pge");
    await getDb().insert(pages).values({ id: pageId, organisationId: org.id, spaceId: space.id, sortKey: "a0", kind: "doc", title: "Runbook" });
    const w = await writePage({ actor: { id: author.id, kind: "person" }, organisationId: org.id, pageId, baseVersion: null, markdown: "token ghp_Q7v2Kx9LmZ4pR8tY3wN6bJ1cH5dF0gSaEe2U", channel: "import", idempotencyKey: newId("job") });
    expect(w.ok && w.credentialFlagged).toBe(true);
    return { org, author, reader, admin, pageId };
  }

  it("is hidden from a plain reader in page_history, as on the history screen", async () => {
    const { org, author, reader, admin, pageId } = await flaggedPage();
    const screen = await versionHistory(getDb(), { id: reader.id, organisationId: org.id, role: "member" }, pageId);
    expect(screen!.versions[0]!.credentialFlagged).toBe(false);

    expect((await call(ctxOf(reader), "page_history", { page_id: pageId })).data.versions[0].credential_flagged).toBe(false);
    // Its author (an editor, not a manager) and an admin are told.
    expect((await call(ctxOf(author), "page_history", { page_id: pageId })).data.versions[0].credential_flagged).toBe(true);
    expect((await call(ctxOf(admin), "page_history", { page_id: pageId })).data.versions[0].credential_flagged).toBe(true);
  });

  it("is hidden from a plain reader in read_page, and told to its author", async () => {
    const { reader, author, pageId } = await flaggedPage();
    const read = await call(ctxOf(reader), "read_page", { page_id: pageId });
    expect(read.isError).toBeFalsy();
    expect(read.data.version.credential_flagged).toBe(false);
    expect((await call(ctxOf(author), "read_page", { page_id: pageId })).data.version.credential_flagged).toBe(true);
  });
});
