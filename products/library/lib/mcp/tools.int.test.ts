import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MCP_INLINE_FILE_MAX_BYTES } from "@codefox/shared/mcp/file-result.ts";
import type { McpToolResult } from "@codefox/shared/mcp/server.ts";
import { folderZip } from "@/lib/artifacts/download";
import { saveArtifact } from "@/lib/artifacts/write";
import { ensurePersonalSpace } from "@/lib/auth/provision";
import { getDb } from "@/lib/db/client";
import { docState, pages, roomQuestions, spaceMembers, spaces, users, versionCuts, versions } from "@/lib/db/schema";
import { downloadByLink, uploadByLink } from "@/lib/files/transfer";
import JSZip from "jszip";
import { blobStore } from "@/lib/files/store";
import { uploadFilePage } from "@/lib/files/upload";
import { newId } from "@/lib/ids";
import { settleNotices } from "@/lib/comments/test-jobs";
import { recordUnavailable } from "@/lib/spaces/write";
import { chunks } from "@/lib/test/pdf";
import { seedOrg, seedPerson, seedSpace, type Org } from "@/lib/test/shell-factories";
import { post, readFor, seedVisitWorld } from "@/lib/test/visits";
import { writePage } from "@/lib/write/write";
import type { McpCtx } from "./auth";
import { pageUrl } from "./answer";
import { handleMcpMessage } from "./server";
import { schemaProblems } from "./test-calls";
import { libraryToolset } from "./tools";
import { aiSuggestsIn } from "@/lib/test/space-types";

/**
 * Every tool against a real database, as the person or agent the transport resolved: what each
 * answers, the writes' idempotency and refusals, `create_space` for people and agents, the credential
 * rule for agents, and the leak rule (§7.5, §17) for every tool.
 */

// The file store this file's uploads and reads use (read once, on first use).
const filesDir = mkdtempSync(path.join(os.tmpdir(), "library-mcp-tools-"));
process.env.LIBRARY_FILES_DIR = filesDir;
afterAll(() => rmSync(filesDir, { recursive: true, force: true }));
// A save where AI only proposes files a proposal, whose notice this file never runs.
afterAll(() => settleNotices([org.id]));

const db = () => getDb();
const TOKEN = "ghp_Q7v2Kx9LmZ4pR8tY3wN6bJ1cH5dF0gSaEe2U"; // a GitHub token's shape, flagged by the shared scanner
const SECRET = "Acquisition of Northwind Traders";

type Person = Awaited<ReturnType<typeof seedPerson>> & { kind?: "person" | "agent" };

const ctxOf = (p: Person, sessionId = `mcs_${newId("usr").slice(4)}`): McpCtx => ({
  user: { id: p.id, organisationId: p.organisationId, role: p.role, kind: p.kind ?? "person", name: p.name },
  keyRef: "key_test",
  sessionId,
});

async function call(ctx: McpCtx, name: string, args: Record<string, unknown> = {}): Promise<McpToolResult & { data: Record<string, any> }> {
  const res = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, ctx, libraryToolset);
  const result = res!.result as McpToolResult;
  // Every answer here is held to its tool's output schema, as lib/mcp/test-calls.ts holds the other suites'.
  const problems = schemaProblems(name, result);
  if (problems.length) throw new Error(`${name}'s answer does not match its output schema (lib/mcp/output-schemas.ts): ${problems.join("; ")}`);
  return { ...result, data: (result.structuredContent ?? {}) as Record<string, any> };
}

/** A page with versions written through the write path (channel import), so they are numbered and flagged as in life. */
async function pageWith(org: Org, spaceId: string, author: Person, texts: string[], title = `Page ${newId("pge").slice(4, 10)}`, parentId: string | null = null) {
  const id = newId("pge");
  await db().insert(pages).values({ id, organisationId: org.id, spaceId, parentId, sortKey: `a${Date.now()}${Math.random()}`, kind: "doc", title });
  let base: number | null = null;
  for (const markdown of texts) {
    const r = await writePage({ actor: { id: author.id, kind: "person" }, organisationId: org.id, pageId: id, baseVersion: base, markdown, channel: "import", idempotencyKey: newId("job") });
    if (!r.ok) throw new Error(r.message);
    base = r.version;
  }
  return { id, title };
}

let org: Org;
let owner: Person;
let member: Person;
let admin: Person;
let agent: Person;
let foreign: Person;
let personal: string;
let secret: { id: string; slug: string };
let open: { id: string; slug: string };
let direct: { id: string; slug: string };
let secretPage: { id: string };
let openPage: { id: string; title: string };
let flagged: { id: string };
let secretFile: string;
let runbook: { id: string };

beforeAll(async () => {
  org = await seedOrg();
  // Where AI only proposes: types that say suggest, as 0049 left every install already there.
  await aiSuggestsIn(org.id);
  owner = await seedPerson(org, { name: "Olive Owner" });
  member = await seedPerson(org);
  admin = await seedPerson(org, { role: "admin" });
  agent = { ...(await seedPerson(org, { kind: "agent", name: "Decks agent" })), kind: "agent" };
  await db().update(users).set({ ownerUserId: owner.id }).where(eq(users.id, agent.id));
  foreign = await seedPerson(await seedOrg(), { role: "admin" });
  personal = await ensurePersonalSpace(db(), { id: owner.id, organisationId: org.id, email: owner.email });

  secret = await seedSpace(org, { name: `${SECRET} space`, visibility: "private", members: [[owner.id, "manage"]] });
  open = await seedSpace(org, { name: "Handbook", visibility: "org", members: [[owner.id, "manage"], [member.id, "edit"], [agent.id, "edit"]] });
  // The agent's narrow rights: it may edit here, where AI writes directly, and nowhere private.
  direct = await seedSpace(org, { name: "Decks", visibility: "private", members: [[owner.id, "manage"], [agent.id, "edit"]] });
  await db().update(spaces).set({ aiWritesDirectly: true }).where(eq(spaces.id, direct.id));

  secretPage = await pageWith(org, secret.id, owner, [`# ${SECRET}\n\nTerms.`, `# ${SECRET}\n\nTerms, revised.`], SECRET);
  openPage = await pageWith(org, open.id, owner, ["# Holidays\n\nTwenty-five days."], "Holidays");
  flagged = await pageWith(org, direct.id, owner, ["# Setup\n\nNothing yet.", `# Setup\n\ntoken = ${TOKEN}`], "Setup");

  // Links: the secret space links out to the handbook, and a flagged page links to the runbook.
  await pageWith(org, secret.id, owner, [`About [[${open.slug}:Holidays]] for the ${SECRET}.`], `${SECRET}, links`);
  await pageWith(org, open.id, owner, ["Read [[Holidays]] before you book."], "Leave policy");
  runbook = await pageWith(org, direct.id, owner, ["# Runbook\n\nHow we rotate keys."], "Runbook");
  await pageWith(org, direct.id, owner, [`token = ${TOKEN}\n\nThe [[Runbook]] says how to rotate it.`], "Setup notes");
  const file = await uploadFilePage({ actor: { ...owner, kind: "person" }, spaceId: secret.id, fileName: `${SECRET}.txt`, body: chunks(Buffer.from("secret terms")) });
  if (!file.ok) throw new Error(file.message);
  secretFile = file.pageId;
});

describe("list_spaces", () => {
  it("lists what the caller reads, and says where save_page lands as a version", async () => {
    const { data } = await call(ctxOf(owner), "list_spaces");
    const byId = new Map(data.spaces.map((s: any) => [s.id, s]));
    expect(byId.get(personal)).toMatchObject({ kind: "personal", your_right: "manage", can_save: true });
    expect(byId.get(open.id)).toMatchObject({ your_right: "manage", ai_writes_directly: false, can_save: false });
    expect(byId.get(direct.id)).toMatchObject({ ai_writes_directly: true, can_save: true });
    expect(byId.has(secret.id)).toBe(true);
  });
});

describe("list_pages", () => {
  // How a page is marked (0059): every page carries it, not marked until someone marks it.
  const UNMARKED = { audience: null, confidential: false };
  it("answers a space's tree, by id or slug, down to the depth asked, counting what it left out", async () => {
    const space = await seedSpace(org, { members: [[owner.id, "manage"]] });
    const top = await pageWith(org, space.id, owner, ["top"], "Top");
    const mid = await pageWith(org, space.id, owner, ["mid"], "Middle", top.id);
    await pageWith(org, space.id, owner, ["leaf"], "Leaf", mid.id);

    const full = await call(ctxOf(owner), "list_pages", { space: space.slug });
    expect(full.data.pages).toEqual([
      // Release 4: each page with its address (lib/mcp/surface.ts).
      { id: top.id, title: "Top", kind: "doc", key: null, classification: UNMARKED, client_meta: null, latest_version: 1, changed_at: expect.any(String), url: pageUrl(top.id), children: [{ id: mid.id, title: "Middle", kind: "doc", key: null, classification: UNMARKED, client_meta: null, latest_version: 1, changed_at: expect.any(String), url: pageUrl(mid.id), children: [expect.objectContaining({ title: "Leaf" })] }] },
    ]);

    const shallow = await call(ctxOf(owner), "list_pages", { space: space.id, depth: 1 });
    expect(shallow.data.pages).toEqual([{ id: top.id, title: "Top", kind: "doc", key: null, classification: UNMARKED, client_meta: null, children_not_listed: 1, latest_version: 1, changed_at: expect.any(String), url: pageUrl(top.id) }]);

    const under = await call(ctxOf(owner), "list_pages", { space: space.id, parent_id: mid.id });
    expect(under.data.pages.map((p: any) => p.title)).toEqual(["Leaf"]);
  });
});

describe("read_page", () => {
  it("reads the latest version, a numbered one and a named one", async () => {
    const latest = await call(ctxOf(owner), "read_page", { page_id: secretPage.id });
    expect(latest.data).toMatchObject({ latest_version: 2, version: { number: 2 }, text: `# ${SECRET}\n\nTerms, revised.`, next_offset: null });
    expect((await call(ctxOf(owner), "read_page", { page_id: secretPage.id, version: 1 })).data.text).toBe(`# ${SECRET}\n\nTerms.`);
    await db().update(versions).set({ name: "Sent to Apex" }).where(and(eq(versions.pageId, secretPage.id), eq(versions.number, 1)));
    expect((await call(ctxOf(owner), "read_page", { page_id: secretPage.id, version_name: "Sent to Apex" })).data.version).toMatchObject({ number: 1, name: "Sent to Apex" });
    const missing = await call(ctxOf(owner), "read_page", { page_id: secretPage.id, version: 9 });
    expect(missing).toMatchObject({ isError: true, data: { error: "no-such-version", latest_version: 2 } });
  });

  it("windows long text by offset and limit", async () => {
    const page = await pageWith(org, personal, owner, ["abcdefghij"]);
    const first = await call(ctxOf(owner), "read_page", { page_id: page.id, limit: 4 });
    expect(first.data).toMatchObject({ text: "abcd", offset: 0, total_chars: 10, next_offset: 4 });
    const last = await call(ctxOf(owner), "read_page", { page_id: page.id, offset: 8, limit: 4 });
    expect(last.data).toMatchObject({ text: "ij", next_offset: null });
  });

});

describe("client_meta (§8.6)", () => {
  it("tells a reader what a client import said a page is, on read_page, list_pages and search, and null for a page with none", async () => {
    const client = await seedSpace(org, { name: "Apex client", visibility: "private", members: [[owner.id, "manage"], [member.id, "read"]] });
    const deck = await pageWith(org, client.id, owner, ["# Apex deck\n\nQuarterly pricing for Apex."], "Apex deck");
    const pdf = await pageWith(org, client.id, owner, ["# Apex deck PDF\n\nQuarterly pricing for Apex."], "Apex deck PDF");
    const notes = await pageWith(org, client.id, owner, ["# Apex notes\n\nQuarterly pricing notes."], "Apex notes");
    await db()
      .update(pages)
      .set({ importKey: "plan:apex/deck.md", clientMeta: { fennecDealId: "deal_apex", kind: "deck", audience: "client", confidential: true, cut: "locked", pairedWith: pdf.id }, audience: "client", confidential: true })
      .where(eq(pages.id, deck.id));
    const said = { audience: "client", confidential: true, kind: "deck", fennec_deal_id: "deal_apex", cut: "locked", paired_with: pdf.id, import_key: "plan:apex/deck.md" };
    const ctx = ctxOf(member);

    expect((await call(ctx, "read_page", { page_id: deck.id })).data.client_meta).toEqual(said);
    expect((await call(ctx, "read_page", { page_id: notes.id })).data).toMatchObject({ client_meta: null, text: expect.stringContaining("Apex notes") });

    const listed = new Map((await call(ctx, "list_pages", { space: client.slug })).data.pages.map((p: any) => [p.id, p.client_meta]));
    expect(listed.get(deck.id)).toEqual(said);
    expect(listed.get(notes.id)).toBeNull();

    const found = await call(ctx, "search", { query: "quarterly pricing", space: client.id });
    const hits = new Map(found.data.hits.map((h: any) => [h.page_id, h.client_meta]));
    expect(hits.get(deck.id)).toEqual(said);
    expect(hits.get(notes.id)).toBeNull();
  });

  it("names the other format only to someone who reads it, and never answers for a page the caller cannot read", async () => {
    // An org-wide page paired with a page in the secret space: its other format is the secret one.
    const wide = await seedSpace(org, { name: "Rates", visibility: "org", members: [[owner.id, "manage"]] });
    const card = await pageWith(org, wide.id, owner, ["# Rate card\n\nRates for Apex."], "Apex rate card");
    const hidden = await pageWith(org, secret.id, owner, [`# ${SECRET} deck\n\nRates for Apex.`], `${SECRET} deck`);
    await db().update(pages).set({ clientMeta: { audience: "internal", pairedWith: hidden.id }, audience: "internal" }).where(eq(pages.id, card.id));
    await db().update(pages).set({ importKey: `plan:${SECRET}`, clientMeta: { kind: SECRET, audience: "client", confidential: true }, audience: "client", confidential: true }).where(eq(pages.id, hidden.id));

    expect((await call(ctxOf(member), "read_page", { page_id: card.id })).data.client_meta).toEqual({
      audience: "internal", confidential: false, kind: null, fennec_deal_id: null, cut: null, paired_with: null, import_key: null,
    });
    expect((await call(ctxOf(owner), "read_page", { page_id: card.id })).data.client_meta.paired_with).toBe(hidden.id);
    expect((await call(ctxOf(owner), "read_page", { page_id: hidden.id })).data.client_meta).toMatchObject({ kind: SECRET, import_key: `plan:${SECRET}` });

    for (const who of [member, agent, foreign]) {
      const ctx = ctxOf(who);
      const answers = [
        await call(ctx, "read_page", { page_id: hidden.id }),
        await call(ctx, "list_pages", { space: secret.slug }),
        await call(ctx, "list_pages", { space: wide.slug }),
        await call(ctx, "search", { query: "rates for apex" }),
      ];
      expect(answers[0]!.data).toEqual((await call(ctx, "read_page", { page_id: newId("pge") })).data);
      expect(answers[1]!.data).toEqual((await call(ctx, "list_pages", { space: "no-such-space" })).data);
      for (const a of answers) {
        expect(JSON.stringify(a).includes(SECRET), who.name).toBe(false);
        expect(JSON.stringify(a).includes(hidden.id), who.name).toBe(false);
      }
    }
  });
});

describe("page_history and diff_versions", () => {
  it("lists versions newest first, in pages", async () => {
    const { data } = await call(ctxOf(owner), "page_history", { page_id: secretPage.id, limit: 1 });
    expect(data).toMatchObject({ total: 2, versions: [{ number: 2, channel: "import", authors: ["Olive Owner"], credential_flagged: false }], next_offset: 1 });
  });

  it("diffs two versions' markdown, to the latest by default", async () => {
    const { data } = await call(ctxOf(owner), "diff_versions", { page_id: secretPage.id, from: 1 });
    expect(data).toMatchObject({ from: 1, to: 2, added: 1, removed: 1 });
    expect(data.diff).toContain("-Terms.");
    expect(data.diff).toContain("+Terms, revised.");
  });
});

describe("search, backlinks and related", () => {
  it("searches what the caller reads, matches marked, narrowed by space and kind", async () => {
    const { data } = await call(ctxOf(member), "search", { query: "twenty-five" });
    expect(data.total).toBe(1);
    expect(data.hits[0]).toMatchObject({ page_id: openPage.id, title: "Holidays", kind: "doc", space: { id: open.id }, url: expect.stringContaining(openPage.id) });
    expect(data.hits[0].snippet).toMatch(/\*\*Twenty\*\*/i);
    expect((await call(ctxOf(member), "search", { query: "twenty-five", space: open.slug, kind: "doc" })).data.total).toBe(1);
    expect((await call(ctxOf(member), "search", { query: "twenty-five", kind: "file" })).data.total).toBe(0);
    expect((await call(ctxOf(member), "search", { query: "twenty-five", changed_after: "soon" })).data.error).toBe("invalid-argument");
  });

  it("lists what links to a page, once per linking page, with its sentence and whether the caller may edit it", async () => {
    const { data } = await call(ctxOf(member), "graph", { action: "backlinks", page_id: openPage.id });
    expect(data).toMatchObject({ page: { page_id: openPage.id }, total: 1, next_offset: null });
    expect(data.linked_from).toEqual([
      expect.objectContaining({ title: "Leave policy", can_edit: true, links: [expect.objectContaining({ context: "Read Holidays before you book.", type: null })] }),
    ]);
  });

  it("walks a page's neighbourhood two steps out, with each link's context", async () => {
    const a = await pageWith(org, personal, owner, ["Next is [[Bravo]]."], "Alpha");
    const b = await pageWith(org, personal, owner, ["Then [[Charlie]]."], "Bravo");
    const c = await pageWith(org, personal, owner, ["The end."], "Charlie");
    const one = await call(ctxOf(owner), "related", { page_id: a.id });
    expect(one.data.pages.map((p: any) => [p.title, p.depth])).toEqual([["Bravo", 1]]);
    const two = await call(ctxOf(owner), "related", { page_id: a.id, depth: 2 });
    expect(two.data.pages.map((p: any) => [p.title, p.depth])).toEqual([["Bravo", 1], ["Charlie", 2]]);
    expect(two.data.edges).toEqual(
      expect.arrayContaining([expect.objectContaining({ from: a.id, to: b.id, context: "Next is Bravo." }), expect.objectContaining({ from: b.id, to: c.id })]),
    );
    // Two steps is as far as it goes (§15.4).
    expect((await call(ctxOf(owner), "related", { page_id: a.id, depth: 3 })).data.pages).toEqual(two.data.pages);
  });
});

describe("graph's path and map", () => {
  it("joins two pages by the shortest chain of links, each hop with its sentence and type", async () => {
    const quote = await pageWith(org, personal, owner, ["Priced from the [[Rate card]]."], "Quote");
    const rate = await pageWith(org, personal, owner, ["---\nsupersedes: [[Old rates]]\n---\n\nRates."], "Rate card");
    const old = await pageWith(org, personal, owner, ["Rates, 2025."], "Old rates");
    const { data } = await call(ctxOf(owner), "graph", { action: "path", from_page_id: quote.id, to_page_id: old.id });
    expect(data.found).toBe(true);
    expect(data.pages.map((p: any) => p.title)).toEqual(["Quote", "Rate card", "Old rates"]);
    expect(data.pages[0].url).toContain(quote.id);
    expect(data.hops).toEqual([
      expect.objectContaining({ from: quote.id, to: rate.id, type: null, context: "Priced from the Rate card." }),
      expect.objectContaining({ from: rate.id, to: old.id, type: "supersedes", context: "supersedes: [[Old rates]]" }),
    ]);
    expect((await call(ctxOf(owner), "graph", { action: "path", from_page_id: quote.id, to_page_id: old.id, max_steps: 1 })).data).toEqual({ found: false, reason: "too-far", steps_searched: 1 });
    expect((await call(ctxOf(owner), "graph", { action: "path", from_page_id: quote.id, to_page_id: old.id, max_steps: 0 })).data.error).toBe("invalid-argument");
  });

  it("maps a space, a branch or everything: hubs first, then what nothing links to", async () => {
    const { data } = await call(ctxOf(member), "graph", { action: "map", space: open.slug });
    expect(data.scope.space).toMatchObject({ id: open.id, slug: open.slug });
    expect(data.hubs[0]).toMatchObject({ page_id: openPage.id, title: "Holidays", links_in: 1, links_out: 0 });
    expect(data.unlinked.pages.map((p: any) => p.title)).toEqual(["Leave policy"]);
    expect(data.links).toEqual({ inside: 1, outward: 0, inward: 0 });
    const everything = await call(ctxOf(member), "graph", { action: "map" });
    expect(everything.data.scope).toEqual({ space: null, under: null });
    expect(everything.data.parts.map((p: any) => p.id)).toContain(open.id);
    expect((await call(ctxOf(member), "graph", { action: "map", space: open.slug, limit: 0 })).data.error).toBe("invalid-argument");
  });

  it("withholds from an agent the sentence a flagged page's link sits in, on a hop as on related", async () => {
    const r = await call(ctxOf(agent), "graph", { action: "path", from_page_id: flagged.id, to_page_id: runbook.id });
    // Setup itself is flagged, and links nowhere; Setup notes (flagged) links to the runbook.
    expect(r.data.found).toBe(false);
    const notes = (await db().select({ id: pages.id }).from(pages).where(and(eq(pages.organisationId, org.id), eq(pages.title, "Setup notes"))))[0]!;
    const hop = await call(ctxOf(agent), "graph", { action: "path", from_page_id: notes.id, to_page_id: runbook.id });
    expect(hop.data.hops[0]).toMatchObject({ from: notes.id, to: runbook.id, context: null, withheld: "credential-flagged" });
    expect(JSON.stringify(hop.data)).not.toContain(TOKEN);
  });
});

describe("the credential rule for agents (§16.4)", () => {
  it("refuses an agent a flagged version, and its owner's own key reads it", async () => {
    const refused = await call(ctxOf(agent), "read_page", { page_id: flagged.id });
    expect(refused).toMatchObject({ isError: true, data: { error: "credential-flagged" } });
    expect(JSON.stringify(refused)).not.toContain(TOKEN);
    expect((await call(ctxOf(agent), "diff_versions", { page_id: flagged.id, from: 1 })).data.error).toBe("credential-flagged");
    // The unflagged version is still the agent's to read.
    expect((await call(ctxOf(agent), "read_page", { page_id: flagged.id, version: 1 })).data.text).toBe("# Setup\n\nNothing yet.");

    const mine = await call(ctxOf(owner), "read_page", { page_id: flagged.id });
    expect(mine.data).toMatchObject({ version: { credential_flagged: true } });
    expect(mine.data.text).toContain(TOKEN);
  });

  it("leaves flagged versions out of an agent's search, and withholds the sentence a flagged page's link sits in", async () => {
    expect((await call(ctxOf(owner), "search", { query: "rotate" })).data.total).toBe(2);
    const agentSearch = await call(ctxOf(agent), "search", { query: "rotate" });
    expect(agentSearch.data.hits.map((h: any) => h.title)).toEqual(["Runbook"]);
    expect(agentSearch.data.total).toBe(1);

    const theirs = await call(ctxOf(agent), "graph", { action: "backlinks", page_id: runbook.id });
    expect(theirs.data.linked_from[0]).toMatchObject({ title: "Setup notes", links: [{ context: null, heading: null, withheld: "credential-flagged" }] });
    const mine = await call(ctxOf(owner), "graph", { action: "backlinks", page_id: runbook.id });
    expect(mine.data.linked_from[0].links[0].context).toMatch(/rotate/);

    const near = await call(ctxOf(agent), "related", { page_id: runbook.id });
    expect(near.data.edges).toEqual([expect.objectContaining({ context: null, withheld: "credential-flagged" })]);
    expect(JSON.stringify([theirs, near, agentSearch])).not.toContain(TOKEN);
  });
});

describe("create_space", () => {
  it("makes a space the person manages, with AI writing directly, once per idempotency key", async () => {
    const args = { name: "Apex decks", kind: "client", fennec_company_id: `cmp_${newId("spc").slice(4)}`, idempotency_key: newId("job") };
    const first = await call(ctxOf(owner), "create_space", args);
    expect(first.data).toMatchObject({ space: { name: "Apex decks", kind: "client", visibility: "org", ai_writes_directly: true, can_save: true }, replayed: false });
    const id = first.data.space.id;
    const [row] = await db().select().from(spaces).where(eq(spaces.id, id));
    expect(row).toMatchObject({ createdChannel: "mcp", createdBy: owner.id, aiWritesDirectly: true });
    expect(await db().select({ userId: spaceMembers.userId, right: spaceMembers.spaceRight }).from(spaceMembers).where(eq(spaceMembers.spaceId, id))).toEqual([{ userId: owner.id, right: "manage" }]);

    const again = await call(ctxOf(owner), "create_space", args);
    expect(again.data).toMatchObject({ space: { id }, replayed: true });
    expect(await db().select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.name, "Apex decks")))).toHaveLength(1);
    expect((await call(ctxOf(owner), "create_space", { ...args, name: "Other" })).data.error).toBe("idempotency-key-reused");
  });

  it("names a Fennec company's existing client space only to someone who can read it", async () => {
    const company = `cmp_${newId("spc").slice(4)}`;
    const made = await call(ctxOf(owner), "create_space", { name: `${SECRET} client`, kind: "client", visibility: "private", fennec_company_id: company, idempotency_key: newId("job") });
    expect(made.data.space).toMatchObject({ visibility: "private" });
    const again = await call(ctxOf(owner), "create_space", { name: "Apex again", kind: "client", fennec_company_id: company, idempotency_key: newId("job") });
    expect(again.data.message).toContain(made.data.space.slug);
    for (const who of [member, admin]) {
      const r = await call(ctxOf(who), "create_space", { name: "Apex mine", kind: "client", fennec_company_id: company, idempotency_key: newId("job") });
      expect(r).toMatchObject({ isError: true, data: { error: "refused", message: recordUnavailable({ plural: "Clients", link: { app: "fennec", recordType: "company" } }) } });
      expect(JSON.stringify(r)).not.toContain(SECRET);
      expect(JSON.stringify(r)).not.toContain(made.data.space.slug);
    }
  });

  it("makes an agent's space with its owner managing beside it", async () => {
    const { data } = await call(ctxOf(agent), "create_space", { name: "Agent's decks", idempotency_key: newId("job") });
    const rows = await db().select({ userId: spaceMembers.userId, right: spaceMembers.spaceRight }).from(spaceMembers).where(eq(spaceMembers.spaceId, data.space.id));
    expect(rows.sort((a, b) => a.userId.localeCompare(b.userId))).toEqual([{ userId: agent.id, right: "manage" }, { userId: owner.id, right: "manage" }].sort((a, b) => a.userId.localeCompare(b.userId)));
    expect(data.space).toMatchObject({ visibility: "private", ai_writes_directly: true, your_right: "manage" });
  });

  it("refuses an agent whose owner is switched off or unknown, and makes nothing", async () => {
    const gone = await seedPerson(org, { deactivated: true });
    const orphan = { ...(await seedPerson(org, { kind: "agent" })), kind: "agent" as const };
    const stray = { ...(await seedPerson(org, { kind: "agent" })), kind: "agent" as const };
    await db().update(users).set({ ownerUserId: gone.id }).where(eq(users.id, orphan.id));
    for (const who of [orphan, stray]) {
      const r = await call(ctxOf(who), "create_space", { name: `Nope ${who.id}`, idempotency_key: newId("job") });
      expect(r).toMatchObject({ isError: true, data: { error: "refused" } });
      expect(r.data.message).toMatch(/person who answers for the agent/);
      expect(await db().select({ id: spaces.id }).from(spaces).where(eq(spaces.name, `Nope ${who.id}`))).toEqual([]);
    }
  });
});

describe("save_page", () => {
  it("creates a doc in the person's own space as version 1, an AI write with its session", async () => {
    const ctx = ctxOf(owner);
    const { data } = await call(ctx, "save_page", { space: personal, title: "Deck notes", markdown: "# Deck\n\nOne.", base_version: null, idempotency_key: newId("job") });
    expect(data).toMatchObject({ version: 1, outcome: "version", replayed: false, credential_flagged: false, url: `${process.env.BASE_URL}/p/${data.page_id}` });
    const [v] = await db().select().from(versions).where(eq(versions.pageId, data.page_id));
    expect(v).toMatchObject({ number: 1, channel: "mcp", mcpSessionId: ctx.sessionId, markdown: "# Deck\n\nOne.", authorIds: [owner.id] });
    expect((await db().select().from(pages).where(eq(pages.id, data.page_id)))[0]).toMatchObject({ spaceId: personal, title: "Deck notes", kind: "doc" });
  });

  it("applies the same idempotency key once, for a create and for an update", async () => {
    const ctx = ctxOf(owner);
    const create = { space: personal, title: "Once", markdown: "one", base_version: null, idempotency_key: newId("job") };
    const a = await call(ctx, "save_page", create);
    const b = await call(ctx, "save_page", create);
    expect(b.data).toMatchObject({ page_id: a.data.page_id, version: 1, replayed: true });
    expect(await db().select({ id: pages.id }).from(pages).where(and(eq(pages.spaceId, personal), eq(pages.title, "Once")))).toHaveLength(1);

    const update = { page_id: a.data.page_id, markdown: "two", base_version: 1, idempotency_key: newId("job") };
    expect((await call(ctx, "save_page", update)).data).toMatchObject({ version: 2, replayed: false });
    expect((await call(ctx, "save_page", update)).data).toMatchObject({ version: 2, replayed: true });
    expect(await db().select({ n: versions.number }).from(versions).where(eq(versions.pageId, a.data.page_id))).toHaveLength(2);
  });

  it("refuses a stale base with the current version", async () => {
    const page = await pageWith(org, personal, owner, ["v1", "v2"]);
    const r = await call(ctxOf(owner), "save_page", { page_id: page.id, markdown: "mine", base_version: 1, idempotency_key: newId("job") });
    expect(r).toMatchObject({ isError: true, data: { error: "stale-base", current_version: 2 } });
  });

  it("refuses a page in clash as retryable", async () => {
    const page = await pageWith(org, personal, owner, ["v1"]);
    // A clash held for a person: the state the editor's session leaves when a write clashed with unsaved edits.
    await db().update(docState).set({ state: "clash", baseVersion: 1 }).where(eq(docState.pageId, page.id));
    const r = await call(ctxOf(owner), "save_page", { page_id: page.id, markdown: "mine", base_version: 1, idempotency_key: newId("job") });
    expect(r).toMatchObject({ isError: true, data: { error: "clash", retryable: true, current_version: 1 } });
  });

  it("files a proposal for a doc where AI only proposes, a new doc as a proposed page (release 3), and leaves no page behind (question 3)", async () => {
    const update = await call(ctxOf(member), "save_page", { page_id: openPage.id, markdown: "x", base_version: 1, idempotency_key: newId("job") });
    expect(update.isError).toBeFalsy();
    expect(update.data).toMatchObject({ page_id: openPage.id, outcome: "proposed", base_version: 1 });
    expect(update.data.proposal_id).toMatch(/^prp_/);
    expect(update.data).not.toHaveProperty("version");
    expect((await db().select({ n: versions.number }).from(versions).where(eq(versions.pageId, openPage.id))).length).toBe(1);
    const create = await call(ctxOf(member), "save_page", { space: open.slug, title: "Stray", markdown: "x", base_version: null, idempotency_key: newId("job") });
    expect(create.data).toMatchObject({ outcome: "proposed", page_id: null, title: "Stray" });
    expect(await db().select({ id: pages.id }).from(pages).where(and(eq(pages.organisationId, org.id), eq(pages.title, "Stray")))).toEqual([]);
  });

  it("lets an agent save where AI writes directly, and refuses a new page a base version", async () => {
    const { data } = await call(ctxOf(agent), "save_page", { space: direct.id, title: "Apex deck", markdown: "# Apex", base_version: null, idempotency_key: newId("job") });
    expect(data).toMatchObject({ version: 1 });
    expect((await call(ctxOf(agent), "save_page", { space: direct.id, title: "x", markdown: "x", base_version: 3, idempotency_key: newId("job") })).data.error).toBe("invalid-argument");
  });

  it("saves and flags a credential, and says so", async () => {
    const { data } = await call(ctxOf(owner), "save_page", { space: personal, title: "Keys", markdown: `token = ${TOKEN}`, base_version: null, idempotency_key: newId("job") });
    expect(data).toMatchObject({ credential_flagged: true });
    expect(data.message).toMatch(/flagged/);
  });
});

describe("the leak rule: nothing of a space the caller cannot read reaches any tool", () => {
  const outsiders = () =>
    [
      ["a member without a row", member],
      ["the organisation's admin (private excludes managers)", admin],
      ["an agent with its own narrow rights", agent],
      ["another organisation's admin", foreign],
    ] as const;
  const leaks = (r: unknown) => JSON.stringify(r).includes(SECRET);

  it.each([0, 1, 2, 3])("outsider %#", async (i) => {
    const [, who] = outsiders()[i]!;
    const ctx = ctxOf(who);
    const missing = newId("pge");

    expect(leaks(await call(ctx, "list_spaces"))).toBe(false);
    for (const space of [secret.id, secret.slug]) {
      const r = await call(ctx, "list_pages", { space });
      expect(r.data).toEqual((await call(ctx, "list_pages", { space: "no-such-space" })).data);
      expect(leaks(r)).toBe(false);
    }
    // Every page tool answers the secret page exactly as it answers a page that does not exist.
    for (const [tool, args] of [
      ["read_page", {}],
      ["read_page", { as: "file" }],
      ["read_page", { as: "link" }],
      ["page_history", {}],
      ["diff_versions", { from: 1 }],
      ["page_authors", {}],
      ["graph", { action: "backlinks" }],
      ["related", {}],
      ["graph", { action: "path", to_page_id: openPage.id }],
      ["graph", { action: "map", under: "PAGE" }],
      ["save_page", { markdown: "x", base_version: 2, idempotency_key: newId("job") }],
    ] as const) {
      const target = "as" in args ? secretFile : secretPage.id;
      // The graph's actions name a page by their own parameters.
      const action = "action" in args ? args.action : null;
      const named = (id: string) =>
        action === "path" ? { from_page_id: id, ...args } : action === "map" ? { action, under: id } : { page_id: id, ...args };
      const secretAnswer = await call(ctx, tool, named(target));
      const missingAnswer = await call(ctx, tool, { ...named(missing), ...("idempotency_key" in args ? { idempotency_key: newId("job") } : {}) });
      expect(secretAnswer.data, tool).toEqual(missingAnswer.data);
      expect(leaks(secretAnswer), tool).toBe(false);
    }
    // Search answers the secret's words exactly as it answers words that are nowhere.
    expect((await call(ctx, "search", { query: SECRET })).data).toEqual((await call(ctx, "search", { query: "Zyxwv Qponm" })).data);
    // The secret space's link to the handbook is no backlink, no neighbour, no match, no hub and no count.
    for (const answer of [
      await call(ctx, "graph", { action: "backlinks", page_id: openPage.id }),
      await call(ctx, "related", { page_id: openPage.id, depth: 2 }),
      await call(ctx, "search", { query: "holidays" }),
      await call(ctx, "graph", { action: "map", space: open.slug }),
      await call(ctx, "graph", { action: "map" }),
    ]) {
      expect(leaks(answer)).toBe(false);
    }
    // Nor is it in the changes feed, or among what space_map says a scope is missing.
    const since = (await call(ctx, "changes")).data.cursor;
    const later = await pageWith(org, secret.id, owner, [`${SECRET}: the [[${SECRET} plan]] is due.`], `${SECRET} timetable ${i}`);
    expect(leaks(await call(ctx, "changes", { cursor: since }))).toBe(false);
    expect((await call(ctx, "changes", { cursor: since })).data.changes.map((c: any) => c.page_id)).not.toContain(later.id);
    for (const args of [{ space: open.slug }, {}]) expect(leaks(await call(ctx, "graph", { action: "map", ...args, include: ["unlinked_mentions", "missing_pages"] }))).toBe(false);
    const handbook = await call(ctx, "graph", { action: "map", space: open.id });
    if (!handbook.isError) expect(handbook.data.links).toEqual({ inside: 1, outward: 0, inward: 0 });
    // A space they cannot read is mapped exactly as a space that does not exist.
    expect((await call(ctx, "graph", { action: "map", space: secret.slug })).data).toEqual((await call(ctx, "graph", { action: "map", space: "no-such-space" })).data);
    // Nor does a file reach the secret space, inline or by a link.
    const upload = await call(ctx, "save_page", { space: secret.id, file_name: "planted.txt", content_base64: Buffer.from("x").toString("base64"), base_version: null, idempotency_key: newId("job") });
    expect(upload.data).toEqual((await call(ctx, "save_page", { space: "no-such-space", file_name: "planted.txt", content_base64: "eA==", base_version: null, idempotency_key: newId("job") })).data);
    const create = await call(ctx, "save_page", { space: secret.id, title: "Planted", markdown: "x", base_version: null, idempotency_key: newId("job") });
    expect(create.data.error).toBe("not-found");
    expect(await db().select({ id: pages.id }).from(pages).where(and(eq(pages.organisationId, org.id), eq(pages.title, "Planted")))).toEqual([]);
    // The secret page did not move.
    expect(await db().select({ n: versions.number }).from(versions).where(eq(versions.pageId, secretPage.id))).toHaveLength(2);
  });

  it("keeps one organisation's org-wide spaces from another", async () => {
    const r = await call(ctxOf(foreign), "list_spaces");
    expect(r.data.spaces.map((s: any) => s.id)).not.toContain(open.id);
    expect((await call(ctxOf(foreign), "read_page", { page_id: openPage.id })).data.error).toBe("not-found");
  });
});

describe("artifacts over MCP (§10, §12)", () => {
  const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const COMMIT = "89abcdef0123456789abcdef0123456789abcdef";
  const HTML = '<!doctype html><section data-section="intro"><h1>Hi <span data-reader-field="first_name">you</span></h1><img src="logo.png"><img src="https://cdn.example.com/x.png"></section>';
  const zipOf = async (entries: Record<string, string | Buffer>) => {
    const z = new JSZip();
    for (const [n, d] of Object.entries(entries)) z.file(n, d);
    return z.generateAsync({ type: "nodebuffer" });
  };

  it("saves an artifact's html and assets, says what it leaves out, and reads back its source and files", async () => {
    const ctx = ctxOf(owner);
    const saved = await call(ctx, "save_page", {
      space: personal, kind: "artifact", title: "Apex home", html: HTML, assets: [{ path: "logo.png", content_base64: PNG.toString("base64") }],
      source_commit: COMMIT, cut: "open", audience: "Apex", base_version: null, idempotency_key: newId("job"),
    });
    expect(saved.isError).toBeFalsy();
    expect(saved.data).toMatchObject({ version: 1, kind: "artifact", credential_flagged: false, sections: [{ id: "intro", title: "Hi you" }], reader_fields: ["first_name"], kept: ["logo.png"], unnamed: [], not_kept: [] });
    expect(saved.data.dropped_when_shown).toEqual([{ ref: "https://cdn.example.com/x.png", why: "other-origin" }]);
    expect((await db().select({ kind: pages.kind }).from(pages).where(eq(pages.id, saved.data.page_id)))[0]!.kind).toBe("artifact");

    const read = (await call(ctx, "read_page", { page_id: saved.data.page_id })).data;
    expect(read).toMatchObject({ kind: "artifact", latest_version: 1, source: HTML, total_chars: HTML.length, source_commit: COMMIT, cut: "open", audience: "Apex", scripts_off: false });
    expect(read.assets).toEqual([{ path: "logo.png", content_type: "image/png", size: PNG.length, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    expect((await call(ctx, "read_page", { page_id: saved.data.page_id, offset: 10, limit: 5 })).data).toMatchObject({ source: HTML.slice(10, 15), next_offset: 15 });

    // Its folder comes back whole, as a zip: attached to the answer, or by a link that works once.
    const folder = await call(ctx, "read_page", { page_id: saved.data.page_id, as: "file" });
    expect(folder.data).toMatchObject({ page_id: saved.data.page_id, version: 1, files: 2, mimeType: "application/zip", fileName: "Apex home v1.zip", inline: true });
    const attached = (folder.content as unknown as Array<{ type: string; resource?: { blob: string; mimeType: string } }>).find((c) => c.type === "resource")!.resource!;
    expect(attached.mimeType).toBe("application/zip");
    const back = await JSZip.loadAsync(Buffer.from(attached.blob, "base64"));
    expect(Object.values(back.files).filter((f) => !f.dir).map((f) => f.name).sort()).toEqual(["index.html", "logo.png"]);
    expect(await back.file("index.html")!.async("string")).toBe(HTML);
    expect((await back.file("logo.png")!.async("nodebuffer")).equals(PNG)).toBe(true);
    const link = (await call(ctx, "read_page", { page_id: saved.data.page_id, as: "link" })).data;
    expect(link.download).toMatchObject({ method: "GET", single_use: true, content_type: "application/zip", file_name: "Apex home v1.zip" });
    const token = String(link.download.url).split("/").pop()!;
    expect(await downloadByLink(db(), token)).toMatchObject({ folder: { fileName: "Apex home v1.zip", version: { number: 1 } } });
    expect(await downloadByLink(db(), token)).toBeNull();
    // What came out goes back in: the same zip saved again is the version it came from.
    const again = await call(ctx, "save_page", { page_id: saved.data.page_id, file_name: "home.zip", content_base64: attached.blob, base_version: 1, idempotency_key: newId("job") });
    expect(again.data).toMatchObject({ version: 1, outcome: "unchanged" });
    // A doc has no file and no folder.
    expect((await call(ctx, "read_page", { page_id: openPage.id, as: "file" })).data.error).toBe("invalid-argument");

    // html alone keeps the files it still names; a stale base is refused; the diff is of the source.
    const next = await call(ctx, "save_page", { page_id: saved.data.page_id, html: HTML.replace("Hi", "Hello"), base_version: 1, idempotency_key: newId("job") });
    expect(next.data).toMatchObject({ version: 2, kind: "artifact", kept: ["logo.png"] });
    expect((await call(ctx, "read_page", { page_id: saved.data.page_id })).data.assets).toHaveLength(1);
    expect((await call(ctx, "save_page", { page_id: saved.data.page_id, html: HTML, base_version: 1, idempotency_key: newId("job") })).data).toMatchObject({ error: "stale-base", current_version: 2 });
    const diff = (await call(ctx, "diff_versions", { page_id: saved.data.page_id, from: 1 })).data;
    expect(diff.diff).toContain("+<!doctype html><section");
    // A doc takes no html.
    expect((await call(ctx, "save_page", { page_id: openPage.id, html: HTML, base_version: 1, idempotency_key: newId("job") })).data.error).toBe("not-an-artifact");
  });

  it("hands a folder too large for a call back by a link", async () => {
    const ctx = ctxOf(owner);
    const film = randomBytes(MCP_INLINE_FILE_MAX_BYTES + 1024);
    const saved = await saveArtifact({
      actor: { id: owner.id, kind: "person" },
      viewer: owner,
      target: { spaceId: personal, parentId: null, title: "A film" },
      html: '<video src="film.mp4" controls></video>',
      files: [{ path: "film.mp4", bytes: film }],
      channel: "editor",
    });
    if (!saved.ok) throw new Error(saved.message);
    const read = (await call(ctx, "read_page", { page_id: saved.pageId, as: "file" })).data;
    expect(read.download).toMatchObject({ method: "GET", single_use: true, content_type: "application/zip", file_name: "A film v1.zip" });
    expect(read.message).toContain("download the zip once");
    const got = await downloadByLink(db(), String(read.download.url).split("/").pop()!);
    if (!got || !("folder" in got)) throw new Error("the link gave no folder");
    const parts: Buffer[] = [];
    for await (const chunk of folderZip(blobStore(), got.folder.version)) parts.push(chunk as Buffer);
    const back = await JSZip.loadAsync(Buffer.concat(parts));
    expect((await back.file("film.mp4")!.async("nodebuffer")).equals(film)).toBe(true);
  });

  it("takes a zip in the call, or through a single-use upload link", async () => {
    const ctx = ctxOf(owner);
    const zip = await zipOf({ "index.html": HTML, "logo.png": PNG });
    const inline = await call(ctx, "save_page", { space: personal, kind: "artifact", file_name: "home.zip", content_base64: zip.toString("base64"), base_version: null, idempotency_key: newId("job") });
    expect(inline.data).toMatchObject({ version: 1, kind: "artifact", not_kept: [], kept: ["logo.png"] });
    // A zip is the whole folder: files nothing in the page names, and of any type, are kept and come back in it; a
    // script nothing names is said to be one that never loads.
    const folder = await call(ctx, "save_page", {
      page_id: inline.data.page_id, file_name: "home.zip", content_base64: (await zipOf({ "index.html": HTML, "logo.png": PNG, "spare.png": PNG, "README.md": "# Notes", "js/late.js": "1;" })).toString("base64"), base_version: 1, idempotency_key: newId("job"),
    });
    expect(folder.data).toMatchObject({ version: 2, kept: ["README.md", "js/late.js", "logo.png", "spare.png"], unnamed: ["js/late.js"], by_path: ["spare.png"] });
    expect(folder.data.message).toContain("never load");
    // And a picture nothing names is said to answer at its path, to the page's script and its readers alike.
    expect(folder.data.message).toContain("to anyone the page is shown to");
    expect((await call(ctx, "read_page", { page_id: inline.data.page_id })).data.assets.map((a: { path: string }) => a.path)).toEqual(["README.md", "js/late.js", "logo.png", "spare.png"]);

    const linked = await call(ctx, "save_page", { space: personal, kind: "artifact", title: "Big deck", upload_size: zip.length, base_version: null, idempotency_key: newId("job") });
    expect(linked.data.upload).toMatchObject({ method: "PUT", single_use: true });
    const token = String(linked.data.upload.url).split("/").pop()!;
    expect(await uploadByLink(db(), token, chunks(zip))).toMatchObject({ ok: true, pageId: linked.data.page_id, version: 1 });
    expect((await call(ctx, "read_page", { page_id: linked.data.page_id })).data).toMatchObject({ kind: "artifact", source: HTML });

    // The link keeps what its call said, for the version the zip becomes.
    const later = ctxOf(owner);
    const said = { note: "Locked cut for Apex", source_commit: COMMIT, cut: "locked", audience: "Apex", other_cut_page_id: linked.data.page_id };
    const kept = await call(later, "save_page", { space: personal, kind: "artifact", title: "Big deck, locked", upload_size: zip.length, ...said, base_version: null, idempotency_key: newId("job") });
    expect(kept.isError).toBeFalsy();
    const keptToken = String(kept.data.upload.url).split("/").pop()!;
    expect(await uploadByLink(db(), keptToken, chunks(zip))).toMatchObject({ ok: true, pageId: kept.data.page_id, version: 1 });
    expect(await uploadByLink(db(), keptToken, chunks(zip)), "single-use").toBeNull();
    expect((await call(ctx, "read_page", { page_id: kept.data.page_id })).data).toMatchObject({
      version: { note: "Locked cut for Apex", channel: "mcp" },
      source_commit: COMMIT,
      cut: "locked",
      audience: "Apex",
      other_cut_page_id: linked.data.page_id,
    });
    expect((await db().select({ session: versions.mcpSessionId }).from(versions).where(eq(versions.pageId, kept.data.page_id)))[0]!.session).toBe(later.sessionId);
  });

  it("records a doc's provenance and cut too, and refuses ones it cannot keep", async () => {
    const ctx = ctxOf(owner);
    const r = await call(ctx, "save_page", { space: personal, title: "Locked notes", markdown: "# Locked", source_commit: COMMIT, cut: "locked", other_cut_page_id: openPage.id, base_version: null, idempotency_key: newId("job") });
    expect(r.data).toMatchObject({ version: 1 });
    const [v] = await db().select({ id: versions.id, sourceCommit: versions.sourceCommit }).from(versions).where(eq(versions.pageId, r.data.page_id));
    expect(v!.sourceCommit).toBe(COMMIT);
    expect(await db().select().from(versionCuts).where(eq(versionCuts.versionId, v!.id))).toMatchObject([{ cut: "locked", otherCutPageId: openPage.id }]);
    expect((await call(ctx, "save_page", { space: personal, title: "x", markdown: "x", source_commit: "abc", base_version: null, idempotency_key: newId("job") })).data.error).toBe("invalid-argument");
    expect((await call(ctx, "save_page", { space: personal, title: "x", markdown: "x", cut: "half", base_version: null, idempotency_key: newId("job") })).data.error).toBe("invalid-argument");
    expect((await call(ctx, "save_page", { space: personal, title: "x", markdown: "x", other_cut_page_id: secretPage.id, base_version: null, idempotency_key: newId("job") })).data.error).toBe(undefined);
    expect((await call(ctxOf(member), "save_page", { space: open.id, title: "x", markdown: "x", other_cut_page_id: secretPage.id, base_version: null, idempotency_key: newId("job") })).data.error).toBe("not-found");
  });

  it("refuses an agent a flagged artifact's source, and keeps a secret artifact from everyone who cannot read it", async () => {
    const flaggedArt = await call(ctxOf(owner), "save_page", { space: direct.id, kind: "artifact", html: `<p>${TOKEN}</p>`, base_version: null, idempotency_key: newId("job") });
    expect(flaggedArt.data.credential_flagged).toBe(true);
    expect((await call(ctxOf(agent), "read_page", { page_id: flaggedArt.data.page_id })).data.error).toBe("credential-flagged");
    // Nor its folder, in the call or by a link.
    for (const as of ["file", "link"]) expect((await call(ctxOf(agent), "read_page", { page_id: flaggedArt.data.page_id, as })).data.error, as).toBe("credential-flagged");
    // Nor a folder holding a file that is text under a picture's name, which the save's scan did not read.
    const disguised = await call(ctxOf(owner), "save_page", {
      space: direct.id, kind: "artifact", html: '<img src="notes.png">', assets: [{ path: "notes.png", content_base64: Buffer.from(`key: ${TOKEN}`).toString("base64") }], base_version: null, idempotency_key: newId("job"),
    });
    expect(disguised.data.credential_flagged).toBe(false);
    for (const as of ["file", "link"]) {
      const held = await call(ctxOf(agent), "read_page", { page_id: disguised.data.page_id, as });
      expect(held.data, as).toMatchObject({ error: "not-scanned", unread_files: ["notes.png"] });
      expect(JSON.stringify(held), as).not.toContain(TOKEN);
    }
    expect((await call(ctxOf(owner), "read_page", { page_id: disguised.data.page_id, as: "file" })).data).toMatchObject({ mimeType: "application/zip", inline: true });
    // From the trash it hands nothing back.
    await db().update(pages).set({ trashedAt: new Date() }).where(eq(pages.id, disguised.data.page_id));
    expect((await call(ctxOf(owner), "read_page", { page_id: disguised.data.page_id, as: "file" })).data.error).toBe("in-trash");
    expect((await call(ctxOf(owner), "read_page", { page_id: flaggedArt.data.page_id })).data.source).toContain(TOKEN);

    // The secret space takes the owner's AI write for this one save.
    await db().update(spaces).set({ aiWritesDirectly: true }).where(eq(spaces.id, secret.id));
    const made = await call(ctxOf(owner), "save_page", { space: secret.id, kind: "artifact", title: `${SECRET} home`, html: `<h1>${SECRET}</h1>`, base_version: null, idempotency_key: newId("job") });
    await db().update(spaces).set({ aiWritesDirectly: false }).where(eq(spaces.id, secret.id));
    const id = made.data.page_id as string;
    expect(id).toMatch(/^pge_/);
    for (const who of [member, admin, agent, foreign]) {
      const ctx = ctxOf(who);
      for (const [tool, args] of [
        ["read_page", {}],
        ["read_page", { as: "file" }],
        ["read_page", { as: "link" }],
        ["diff_versions", { from: 1 }],
        ["save_page", { html: "<p>x</p>", base_version: 1, idempotency_key: newId("job") }],
      ] as const) {
        const secretAnswer = await call(ctx, tool, { page_id: id, ...args });
        const missingAnswer = await call(ctx, tool, { page_id: newId("pge"), ...args, ...("idempotency_key" in args ? { idempotency_key: newId("job") } : {}) });
        expect(secretAnswer.data, tool).toEqual(missingAnswer.data);
        expect(JSON.stringify(secretAnswer).includes(SECRET), tool).toBe(false);
      }
    }
  });
});

describe("room_activity (§11.5, §12)", () => {
  it("answers its owner who read what, for how long and on which page, what they asked, and who is reading now", async () => {
    const w = await seedVisitWorld();
    const clock = { t: Date.now() - 60_000 };
    const sid = await readFor(w, clock, w.tokens.willem, { seconds: 45 });
    await readFor(w, clock, w.tokens.willem, { sid, item: w.items.deck, seconds: 30, section: "2" });
    await post(clock, w.tokens.willem, "ask", { sid, item: w.items.deck, section: "2", body: "What does page two cost?" });
    const res = await call(ctxOf(w.owner), "room_activity", {});
    expect(res.isError).toBeFalsy();
    const [room] = res.data.rooms;
    expect(room).toMatchObject({ id: w.roomId, name: "Apex Rigging: the proposal", alert_kinds: ["opened", "reading", "question"] });
    expect(room.reading_now).toEqual([expect.objectContaining({ invitee: expect.objectContaining({ email: "willem@apex.test" }), on: "The deck", part: "Page 2" })]);
    const visit = res.data.activity.find((a: { kind: string }) => a.kind === "visit");
    expect(visit).toMatchObject({ visit_id: sid, browser: "Safari on macOS", seconds: 75, reading_now: true, ended_at: null });
    expect(visit.items.map((i: { title: string; seconds: number }) => [i.title, i.seconds])).toEqual([["Who we are", 45], ["The deck", 30]]);
    expect(visit.items[0].parts).toEqual([{ part: "what-we-do", title: "What we do", seconds: 45 }]);
    expect(visit.items[1]).toMatchObject({ version: 1, cut: "open", parts: [{ part: "2", title: "Page 2", seconds: 30 }] });
    expect(res.data.activity.find((a: { kind: string }) => a.kind === "question")).toMatchObject({ on: "The deck", part: "Page 2", question: "What does page two cost?", invitee: { name: "Willem Steyn" } });
    expect(JSON.stringify(res.data)).not.toMatch(/token|127\.0\.0\.1|\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);

    const questions = await call(ctxOf(w.owner), "room_activity", { room: w.roomId, kind: "question" });
    expect(questions.data.activity.map((a: { kind: string }) => a.kind)).toEqual(["question"]);
    // The ids Library's suite events carry (library.room.opened's inviteeId, question_asked's questionId), so an agent
    // that heard one finds its row here.
    const [asked] = await getDb().select({ id: roomQuestions.id }).from(roomQuestions).where(eq(roomQuestions.roomId, w.roomId));
    expect(questions.data.activity[0]).toMatchObject({ question_id: asked!.id, invitee: { id: w.inviteeIds.willem } });
    expect(visit.invitee.id).toBe(w.inviteeIds.willem);
    const later = await call(ctxOf(w.owner), "room_activity", { since: new Date(clock.t + 60_000).toISOString() });
    expect(later.data.activity).toEqual([]);
    const paged = await call(ctxOf(w.owner), "room_activity", { limit: 1 });
    expect(paged.data.activity).toHaveLength(1);
    expect(paged.data.next_offset).toBe(1);
    expect((await call(ctxOf(w.owner), "room_activity", { kind: "nonsense" })).isError).toBe(true);
    expect((await call(ctxOf(w.owner), "room_activity", { since: "yesterday-ish" })).isError).toBe(true);
  });

  it("answers whoever may see the room on screen: a manager or editor of its space, an agent by its own right; never a reader or another organisation", async () => {
    const w = await seedVisitWorld();
    const clock = { t: Date.now() - 60_000 };
    await readFor(w, clock, w.tokens.willem, { seconds: 30 });
    const manager = await seedPerson(w.org, { name: "Theo Grant" });
    const editor = await seedPerson(w.org);
    const agent = { ...(await seedPerson(w.org, { kind: "agent" })), kind: "agent" as const };
    const reader = await seedPerson(w.org);
    await db().insert(spaceMembers).values([
      { organisationId: w.org.id, spaceId: w.space.id, userId: manager.id, spaceRight: "manage" },
      { organisationId: w.org.id, spaceId: w.space.id, userId: editor.id, spaceRight: "edit" },
      { organisationId: w.org.id, spaceId: w.space.id, userId: agent.id, spaceRight: "edit" },
      { organisationId: w.org.id, spaceId: w.space.id, userId: reader.id, spaceRight: "read" },
    ]);
    for (const who of [manager, editor, agent]) {
      const all = await call(ctxOf(who), "room_activity", {});
      expect(all.data.rooms.map((r: { id: string }) => r.id), who.name).toEqual([w.roomId]);
      const named = await call(ctxOf(who), "room_activity", { room: w.roomId });
      expect(named.data.activity.find((a: { kind: string }) => a.kind === "visit")?.invitee, who.name).toMatchObject({ name: "Willem Steyn" });
    }
    const stranger = await seedPerson(await seedOrg());
    for (const who of [reader, stranger]) {
      const all = await call(ctxOf(who), "room_activity", {});
      expect(all.data, who.name).toEqual({ rooms: [], activity: [], next_offset: null });
      const named = await call(ctxOf(who), "room_activity", { room: w.roomId });
      const unknown = await call(ctxOf(who), "room_activity", { room: newId("rom") });
      expect(named.isError).toBe(true);
      expect(named.data).toEqual(unknown.data);
      expect(JSON.stringify(named)).not.toContain("Willem");
    }
  });
});
