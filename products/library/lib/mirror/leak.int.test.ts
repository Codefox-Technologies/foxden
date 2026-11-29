/**
 * The permission rule (§7.5, §17) for mirrored spaces: a mirror's pages are pages, and a reader who
 * cannot read its space never learns the title, path, source or existence of one, through the shell,
 * search, links, `related`, MCP or the source line. The same three people as the other leak tests
 * try: a member with no row in the private mirror, the organisation's admin (private shuts admins out),
 * and another organisation's admin. The mirror's file says "zanzibar" and links into an open space,
 * so a leak through backlinks or search shows.
 */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { McpToolResult } from "@codefox/shared/mcp/server.ts";
import { collabTokenFor } from "@/lib/collab/page-token";
import { getDb } from "@/lib/db/client";
import { pages } from "@/lib/db/schema";
import { backlinks, changeImpact, related } from "@/lib/links/queries";
import { page as openPage } from "@/lib/links/test-fixtures";
import type { McpCtx } from "@/lib/mcp/auth";
import { handleMcpMessage } from "@/lib/mcp/server";
import { libraryToolset } from "@/lib/mcp/tools";
import { getPage, pageHistory, readablePages } from "@/lib/pages/queries";
import { search, searchPages } from "@/lib/search/query";
import { getSpace, listSpaces, type Viewer } from "@/lib/spaces/access";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { mirrorDeps, mirroredSpace, mirrorNow, removeTemp, Upstream } from "./test-fixtures";

const db = () => getDb();
const SECRET = "Acquisition of Apex Rigging";
const WORD = "zanzibar";

let owner: Viewer & { name: string };
let outsiders: Array<[string, Viewer & { name: string }]>;
let mirror: { id: string; slug: string };
let secretPage: string;
let budget: string;
const up = new Upstream();

beforeAll(async () => {
  const org = await seedOrg();
  owner = await seedPerson(org, { role: "admin" });
  const member = await seedPerson(org);
  const admin = await seedPerson(org, { role: "admin" });
  const foreignAdmin = await seedPerson(await seedOrg(), { role: "admin" });
  outsiders = [["a member without a row", member], ["the organisation's admin", admin], ["another organisation's admin", foreignAdmin]];

  const open = await seedSpace(org, { name: "Handbook", visibility: "org", members: [[owner.id, "manage"], [member.id, "edit"], [admin.id, "edit"]] });
  budget = await openPage(owner, open.id, "Budget", "The yearly budget.\n");
  up.write("docs/acquisition.md", `# ${SECRET}\n\nThe ${WORD} terms set the [[${open.slug}:Budget]].\n`);
  up.push("The deal", { name: "Owner", email: "owner@elsewhere.example" }, "2026-09-01T10:00:00Z");
  // Private: its manager, the admin who set it up, alone.
  mirror = await mirroredSpace(owner, up.bare, ["docs/**"], { name: `${SECRET} repo`, visibility: "private" });
  await mirrorNow(mirror.id, mirrorDeps());
  secretPage = (await db().select({ id: pages.id }).from(pages).where(and(eq(pages.spaceId, mirror.id), eq(pages.title, SECRET))))[0]!.id;
});

afterAll(removeTemp);

const leaks = (value: unknown) => {
  const s = JSON.stringify(value);
  return s.includes(secretPage) || s.includes(WORD) || s.includes(SECRET) || s.includes(mirror.id) || s.includes("acquisition.md") || s.includes(up.bare);
};

async function mcp(who: Viewer & { name: string }, name: string, args: Record<string, unknown> = {}) {
  const ctx: McpCtx = { user: { id: who.id, organisationId: who.organisationId, role: who.role, kind: "person", name: who.name }, keyRef: "key_test", sessionId: "mcs_leaktest" };
  const res = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, ctx, libraryToolset);
  return (res!.result as McpToolResult).structuredContent ?? {};
}

it("the manager who set it up, who reads it, sees all of it (the control)", async () => {
  expect((await search(db(), owner, WORD)).hits.map((h) => h.id)).toEqual([secretPage]);
  expect((await backlinks(db(), owner, budget))!.map((b) => b.from.id)).toEqual([secretPage]);
  expect(await mcp(owner, "read_page", { page_id: secretPage })).toMatchObject({ title: SECRET, mirrored_from: { path: "docs/acquisition.md" } });
});

describe.each([0, 1, 2])("nothing of a mirror they cannot read reaches %#", (i) => {
  const who = () => outsiders[i]![1];

  it("in the shell: its space, its pages, their history and the editor", async () => {
    expect(leaks(await listSpaces(db(), who()))).toBe(false);
    expect(await getSpace(db(), who(), { id: mirror.id })).toBeNull();
    expect(await getSpace(db(), who(), { slug: mirror.slug })).toBeNull();
    expect(leaks(await readablePages(db(), who()))).toBe(false);
    expect(await getPage(db(), who(), secretPage)).toBeNull();
    expect(await pageHistory(db(), who(), secretPage)).toBeNull();
    expect(await collabTokenFor(db(), who(), secretPage)).toBeNull();
  });

  it("through search, the [[ picker, backlinks, change impact and related", async () => {
    for (const q of [WORD, SECRET, "acquisition", "terms"]) expect(leaks(await search(db(), who(), q)), q).toBe(false);
    expect(leaks(await searchPages(db(), who(), "Apex"))).toBe(false);
    expect(leaks(await backlinks(db(), who(), budget))).toBe(false);
    expect(leaks(await changeImpact(db(), who(), budget))).toBe(false);
    expect(leaks(await related(db(), who(), budget, { depth: 2 }))).toBe(false);
    expect(await backlinks(db(), who(), secretPage)).toBeNull();
    expect(await related(db(), who(), secretPage)).toBeNull();
  });

  it("through MCP", async () => {
    expect(leaks(await mcp(who(), "list_spaces"))).toBe(false);
    expect(leaks(await mcp(who(), "list_pages", { space: mirror.id }))).toBe(false);
    expect(leaks(await mcp(who(), "read_page", { page_id: secretPage }))).toBe(false);
    expect(leaks(await mcp(who(), "search", { query: WORD }))).toBe(false);
    expect(leaks(await mcp(who(), "graph", { action: "backlinks", page_id: budget }))).toBe(false);
    expect(leaks(await mcp(who(), "related", { page_id: budget, depth: 2 }))).toBe(false);
    expect(leaks(await mcp(who(), "page_history", { page_id: secretPage }))).toBe(false);
  });
});
