import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { McpToolResult } from "@codefox/shared/mcp/server.ts";
import { aiSuggestsIn } from "@/lib/test/space-types";

/**
 * Files through MCP (§5.4, §12, §16.4), against a real database and a real file store: a file saved
 * inline and read back as its text, the file or a link; a file too large for a call, through single-use
 * transfer links both ways; idempotency, a stale base and §8.3 for files; and the agent's rule, that a
 * flagged or not yet scanned file is never theirs to read.
 */

const filesDir = mkdtempSync(path.join(os.tmpdir(), "library-mcp-files-"));
process.env.LIBRARY_FILES_DIR = filesDir;
afterAll(() => rmSync(filesDir, { recursive: true, force: true }));

const { MCP_INLINE_FILE_MAX_BYTES } = await import("@codefox/shared/mcp/file-result.ts");
const transfer = await import("@/app/api/transfer/[token]/route");
const { ensurePersonalSpace } = await import("@/lib/auth/provision");
const { getDb } = await import("@/lib/db/client");
const { pages, spaces, transferLinks, users, versionCuts, versions } = await import("@/lib/db/schema");
const { extractVersion } = await import("@/lib/files/extract");
const { blobStore } = await import("@/lib/files/store");
const { newId } = await import("@/lib/ids");
const { seedOrg, seedPerson, seedSpace } = await import("@/lib/test/shell-factories");
const { handleMcpMessage } = await import("./server");
const { libraryToolset } = await import("./tools");
type McpCtx = import("./auth").McpCtx;

const db = () => getDb();
const TOKEN = "ghp_Q7v2Kx9LmZ4pR8tY3wN6bJ1cH5dF0gSaEe2U";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64");

type Person = Awaited<ReturnType<typeof seedPerson>> & { kind?: "person" | "agent" };
const ctxOf = (p: Person): McpCtx => ({
  user: { id: p.id, organisationId: p.organisationId, role: p.role, kind: p.kind ?? "person", name: p.name },
  keyRef: "key_test",
  sessionId: `mcs_${newId("usr").slice(4)}`,
});

async function call(ctx: McpCtx, name: string, args: Record<string, unknown>) {
  const res = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, ctx, libraryToolset);
  // On the wire, a file rides after the text as an embedded resource.
  const result = res!.result as Omit<McpToolResult, "content"> & { content: Array<{ type: string; resource?: { blob: string; mimeType: string } }> };
  return { ...result, data: (result.structuredContent ?? {}) as Record<string, any> };
}

const versionIdOf = async (pageId: string, number: number) =>
  (await db().select({ id: versions.id }).from(versions).where(and(eq(versions.pageId, pageId), eq(versions.number, number))))[0]!.id;
const scan = async (pageId: string, number: number) => extractVersion(db(), blobStore(), await versionIdOf(pageId, number));
const tokenOf = (url: string) => url.split("/api/transfer/")[1]!;
const put = (url: string, bytes: Buffer<ArrayBuffer>) => transfer.PUT(new Request(url, { method: "PUT", body: bytes }), { params: Promise.resolve({ token: tokenOf(url) }) });
const versionRow = async (pageId: string, number: number) => (await db().select().from(versions).where(and(eq(versions.pageId, pageId), eq(versions.number, number))))[0];
const cutOf = async (pageId: string, number: number) => (await db().select().from(versionCuts).where(eq(versionCuts.versionId, await versionIdOf(pageId, number))))[0] ?? null;

let owner: Person;
let member: Person;
let agent: Person;
let personal: string;
let open: { id: string; slug: string };
let direct: { id: string; slug: string };

beforeAll(async () => {
  const org = await seedOrg();
  // Where AI only proposes: types that say suggest, as 0049 left every install already there.
  await aiSuggestsIn(org.id);
  owner = await seedPerson(org, { name: "Olive Owner" });
  member = await seedPerson(org);
  agent = { ...(await seedPerson(org, { kind: "agent" })), kind: "agent" };
  await db().update(users).set({ ownerUserId: owner.id }).where(eq(users.id, agent.id));
  personal = await ensurePersonalSpace(db(), owner);
  open = await seedSpace(org, { visibility: "org", members: [[owner.id, "manage"], [member.id, "edit"]] });
  direct = await seedSpace(org, { visibility: "private", members: [[owner.id, "manage"], [agent.id, "edit"]] });
  await db().update(spaces).set({ aiWritesDirectly: true }).where(eq(spaces.id, direct.id));
});

describe("a file saved inline", () => {
  it("becomes a file page's version 1, an AI write with its session, once per idempotency key", async () => {
    const ctx = ctxOf(owner);
    const args = { space: personal, file_name: "notes.txt", content_base64: b64("Quarterly plan for Apex."), base_version: null, idempotency_key: newId("job"), note: "First cut" };
    const first = await call(ctx, "save_page", args);
    expect(first.data).toMatchObject({ version: 1, outcome: "version", file: { name: "notes.txt", size: 24, content_type: "text/plain" }, credential_flagged: false, scan: { state: "pending" }, replayed: false });
    const pageId = first.data.page_id;
    expect((await db().select().from(pages).where(eq(pages.id, pageId)))[0]).toMatchObject({ kind: "file", title: "notes.txt", spaceId: personal });
    expect((await db().select().from(versions).where(eq(versions.pageId, pageId)))[0]).toMatchObject({ channel: "mcp", mcpSessionId: ctx.sessionId, note: "First cut", fileName: "notes.txt" });

    expect((await call(ctx, "save_page", args)).data).toMatchObject({ page_id: pageId, version: 1, replayed: true });
    expect(await db().select({ id: pages.id }).from(pages).where(and(eq(pages.spaceId, personal), eq(pages.title, "notes.txt")))).toHaveLength(1);
    expect((await call(ctx, "save_page", { ...args, content_base64: b64("Other bytes") })).data.error).toBe("idempotency-key-reused");
  });

  it("reads back as its extracted text once read, as the file itself, or as a single-use link", async () => {
    const ctx = ctxOf(owner);
    const bytes = Buffer.from("Line one about pricing.\nLine two.");
    const { data } = await call(ctx, "save_page", { space: personal, title: "Pricing notes", file_name: "pricing.txt", content_base64: b64(bytes), base_version: null, idempotency_key: newId("job") });
    const pageId = data.page_id;

    const before = await call(ctx, "read_page", { page_id: pageId });
    expect(before.data).toMatchObject({ kind: "file", latest_version: 1, text: null, version: { file: { name: "pricing.txt", text: "being read" } } });
    await scan(pageId, 1);
    const text = await call(ctx, "read_page", { page_id: pageId, limit: 9 });
    expect(text.data).toMatchObject({ text: "Line one ", total_chars: bytes.length, next_offset: 9, version: { credential_flagged: false, file: { text: "read" } } });

    const file = await call(ctx, "read_page", { page_id: pageId, as: "file" });
    const attached = file.content.find((c) => c.type === "resource")!.resource!;
    expect(Buffer.from(attached.blob, "base64").equals(bytes)).toBe(true);
    expect(attached.mimeType).toBe("text/plain");

    const link = await call(ctx, "read_page", { page_id: pageId, as: "link" });
    expect(link.data.download).toMatchObject({ method: "GET", single_use: true });
    const got = await transfer.GET(new Request(link.data.download.url), { params: Promise.resolve({ token: tokenOf(link.data.download.url) }) });
    expect(Buffer.from(await got.arrayBuffer()).equals(bytes)).toBe(true);
    expect((await transfer.GET(new Request(link.data.download.url), { params: Promise.resolve({ token: tokenOf(link.data.download.url) }) })).status).toBe(404);
  });

  it("takes the next version against its base, and refuses a stale one with the current version", async () => {
    const ctx = ctxOf(owner);
    const { data } = await call(ctx, "save_page", { space: personal, file_name: "v.txt", content_base64: b64("one"), base_version: null, idempotency_key: newId("job") });
    const next = await call(ctx, "save_page", { page_id: data.page_id, file_name: "v.txt", content_base64: b64("two"), base_version: 1, idempotency_key: newId("job") });
    expect(next.data).toMatchObject({ page_id: data.page_id, version: 2 });
    const stale = await call(ctx, "save_page", { page_id: data.page_id, file_name: "v.txt", content_base64: b64("three"), base_version: 1, idempotency_key: newId("job") });
    expect(stale).toMatchObject({ isError: true, data: { error: "stale-base", current_version: 2 } });
    // A file is not a doc's text, nor the reverse.
    expect((await call(ctx, "save_page", { page_id: data.page_id, markdown: "x", base_version: 2, idempotency_key: newId("job") })).data.error).toBe("not-a-doc");
  });

  it("is refused where AI does not write directly, leaving no page behind", async () => {
    const r = await call(ctxOf(member), "save_page", { space: open.slug, file_name: "stray.txt", content_base64: b64("x"), base_version: null, idempotency_key: newId("job") });
    expect(r.data.error).toBe("proposals-only");
    expect(r.data.message).toMatch(/a file, an artifact or a template's copy cannot be proposed/);
    const link = await call(ctxOf(member), "save_page", { space: open.slug, file_name: "stray.txt", upload_size: 20_000_000, base_version: null, idempotency_key: newId("job") });
    expect(link.data.error).toBe("proposals-only");
    expect(await db().select({ id: pages.id }).from(pages).where(and(eq(pages.spaceId, open.id), eq(pages.title, "stray.txt")))).toEqual([]);
  });

  it("refuses bytes over the inline limit, pointing at an upload link", async () => {
    const big = b64(Buffer.alloc(MCP_INLINE_FILE_MAX_BYTES + 1));
    const r = await call(ctxOf(owner), "save_page", { space: personal, file_name: "big.bin", content_base64: big, base_version: null, idempotency_key: newId("job") });
    expect(r).toMatchObject({ isError: true, data: { error: "too-large" } });
    expect(r.data.message).toMatch(/upload_size/);
  });
});

describe("a file too large for a call", () => {
  it("goes up and comes down through single-use transfer links", async () => {
    const ctx = ctxOf(owner);
    const bytes = randomBytes(MCP_INLINE_FILE_MAX_BYTES + 1024);
    const key = newId("job");
    const ask = { space: personal, title: "Board pack", file_name: "board.bin", upload_size: bytes.length, base_version: null, idempotency_key: key };
    const asked = await call(ctx, "save_page", ask);
    expect(asked.data).toMatchObject({ upload: { method: "PUT", single_use: true }, replayed: false });
    const pageId = asked.data.page_id;
    // A retry answers for the same page, with a fresh link; the first is still good.
    const again = await call(ctx, "save_page", ask);
    expect(again.data).toMatchObject({ page_id: pageId, replayed: true });
    expect(await db().select({ id: pages.id }).from(pages).where(and(eq(pages.spaceId, personal), eq(pages.title, "Board pack")))).toHaveLength(1);
    // Until the bytes arrive the page has no version.
    expect((await call(ctx, "read_page", { page_id: pageId })).data).toMatchObject({ latest_version: null, text: null });

    const url = asked.data.upload.url;
    const put = await transfer.PUT(new Request(url, { method: "PUT", body: bytes }), { params: Promise.resolve({ token: tokenOf(url) }) });
    expect(put.status).toBe(201);
    expect((await transfer.PUT(new Request(url, { method: "PUT", body: bytes }), { params: Promise.resolve({ token: tokenOf(url) }) })).status).toBe(404);
    // The retry's link was minted against no version: the page has one now, so it is refused.
    const late = await transfer.PUT(new Request(again.data.upload.url, { method: "PUT", body: bytes }), { params: Promise.resolve({ token: tokenOf(again.data.upload.url) }) });
    expect(late.status).toBe(409);
    expect((await db().select().from(versions).where(eq(versions.pageId, pageId)))[0]).toMatchObject({ number: 1, channel: "mcp" });

    // Over the inline limit, `as: "file"` answers with a download link.
    const read = await call(ctx, "read_page", { page_id: pageId, as: "file" });
    expect(read.data.download).toMatchObject({ method: "GET", single_use: true });
    expect(read.content.some((c) => c.type === "resource")).toBe(false);
    const got = await transfer.GET(new Request(read.data.download.url), { params: Promise.resolve({ token: tokenOf(read.data.download.url) }) });
    expect(sha(Buffer.from(await got.arrayBuffer()))).toBe(sha(bytes));

    // The next version goes up the same way, against its base.
    const nextLink = await call(ctx, "save_page", { page_id: pageId, file_name: "board.bin", upload_size: bytes.length, base_version: 1, idempotency_key: newId("job") });
    expect(nextLink.data).toMatchObject({ page_id: pageId, upload: { method: "PUT" } });
    expect((await call(ctx, "save_page", { page_id: pageId, file_name: "board.bin", upload_size: bytes.length, base_version: null, idempotency_key: newId("job") })).data).toMatchObject({ error: "stale-base", current_version: 1 });
  });
});

describe("an upload link keeps what its call said", () => {
  it("gives the version its bytes become the call's note, session, source_commit and cut", async () => {
    const ctx = ctxOf(owner);
    const bytes = randomBytes(MCP_INLINE_FILE_MAX_BYTES + 512);
    const openCut = await call(ctx, "save_page", { space: personal, title: "Apex deck, open cut", markdown: "# Apex deck", base_version: null, idempotency_key: newId("job") });
    const said = { note: "Built for Apex", source_commit: COMMIT, cut: "locked", audience: "Apex", other_cut_page_id: openCut.data.page_id };
    const key = newId("job");
    const ask = { space: personal, title: "Apex deck, locked", file_name: "apex.pdf", upload_size: bytes.length, base_version: null, idempotency_key: key, ...said };
    const asked = await call(ctx, "save_page", ask);
    expect(asked.isError).toBeFalsy();
    expect(asked.data.message).toMatch(/note, source_commit and cut/);
    const pageId = asked.data.page_id;
    // The same key with other words is another request, refused as ever.
    expect((await call(ctx, "save_page", { ...ask, source_commit: "f".repeat(40) })).data.error).toBe("idempotency-key-reused");
    expect((await call(ctx, "save_page", { ...ask, cut: "open" })).data.error).toBe("idempotency-key-reused");

    expect((await put(asked.data.upload.url, bytes)).status).toBe(201);
    expect(await versionRow(pageId, 1)).toMatchObject({ channel: "mcp", mcpSessionId: ctx.sessionId, note: "Built for Apex", sourceCommit: COMMIT, fileName: "apex.pdf" });
    expect(await cutOf(pageId, 1)).toMatchObject({ cut: "locked", audience: "Apex", otherCutPageId: openCut.data.page_id });

    // The next version through a link keeps its own call's words, and only those (new bytes: the same ones make none).
    const later = ctxOf(owner);
    const second = randomBytes(MCP_INLINE_FILE_MAX_BYTES + 512);
    const next = await call(later, "save_page", { page_id: pageId, file_name: "apex.pdf", upload_size: second.length, base_version: 1, idempotency_key: newId("job"), note: "Second pass" });
    expect((await put(next.data.upload.url, second)).status).toBe(201);
    expect(await versionRow(pageId, 2)).toMatchObject({ mcpSessionId: later.sessionId, note: "Second pass", sourceCommit: null });
    expect(await cutOf(pageId, 2)).toBeNull();

    // And MCP says so: a generator checks what it saved without reading the database.
    const first = { source_commit: COMMIT, cut: "locked", audience: "Apex", other_cut_page_id: openCut.data.page_id };
    expect((await call(ctx, "read_page", { page_id: pageId, version: 1 })).data.version).toMatchObject(first);
    const history = (await call(ctx, "page_history", { page_id: pageId })).data.versions;
    expect(history[1]).toMatchObject({ number: 1, ...first });
    expect(history[0]).toMatchObject({ number: 2 });
    expect(history[0]).not.toHaveProperty("source_commit");
    expect(history[0]).not.toHaveProperty("cut");
  });

  it("stays single-use: a spent, stale or expired link refuses, and writes nothing", async () => {
    const ctx = ctxOf(owner);
    const bytes = randomBytes(MCP_INLINE_FILE_MAX_BYTES + 256);
    const made = await call(ctx, "save_page", { space: personal, file_name: "board-v1.bin", content_base64: b64("first"), base_version: null, idempotency_key: newId("job") });
    const pageId = made.data.page_id;
    const link = async (note: string) => (await call(ctx, "save_page", { page_id: pageId, file_name: "board.bin", upload_size: bytes.length, base_version: 1, idempotency_key: newId("job"), note, source_commit: COMMIT })).data.upload.url as string;
    const first = await link("First link");
    const second = await link("Second link");
    const third = await link("Third link");

    expect((await put(first, bytes)).status).toBe(201);
    expect((await put(first, bytes)).status, "spent").toBe(404);
    expect((await put(second, bytes)).status, "stale: version 2 landed first").toBe(409);
    await db().update(transferLinks).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(transferLinks.id, sha(Buffer.from(tokenOf(third)))));
    expect((await put(third, bytes)).status, "expired").toBe(404);
    const all = await db().select({ number: versions.number, note: versions.note }).from(versions).where(eq(versions.pageId, pageId));
    expect(all.sort((a, b) => a.number - b.number)).toEqual([{ number: 1, note: null }, { number: 2, note: "First link" }]);
  });

  it("refuses the bytes when the other cut's page is gone by the time they arrive", async () => {
    const ctx = ctxOf(owner);
    const bytes = randomBytes(MCP_INLINE_FILE_MAX_BYTES + 128);
    const other = await call(ctx, "save_page", { space: personal, title: "Open cut, soon trashed", markdown: "# Open", base_version: null, idempotency_key: newId("job") });
    const asked = await call(ctx, "save_page", { space: personal, file_name: "locked.bin", upload_size: bytes.length, cut: "locked", other_cut_page_id: other.data.page_id, base_version: null, idempotency_key: newId("job") });
    await db().update(pages).set({ trashedAt: new Date() }).where(eq(pages.id, other.data.page_id));
    expect((await put(asked.data.upload.url, bytes)).status).toBe(404);
    expect(await db().select().from(versions).where(eq(versions.pageId, asked.data.page_id))).toEqual([]);
  });
});

describe("an agent and a file (§16.4)", () => {
  it("never reads a file not yet scanned, nor one flagged, and its owner reads both", async () => {
    const agentCtx = ctxOf(agent);
    const clean = await call(agentCtx, "save_page", { space: direct.id, file_name: "deck-notes.txt", content_base64: b64("Apex deck notes."), base_version: null, idempotency_key: newId("job") });
    expect(clean.data).toMatchObject({ version: 1 });
    for (const as of ["text", "file", "link"]) {
      // Not yet scanned is said to be that, not a credential (release 2).
      expect((await call(agentCtx, "read_page", { page_id: clean.data.page_id, as })).data.error, `unscanned, as ${as}`).toBe("not-yet-scanned");
    }
    await scan(clean.data.page_id, 1);
    expect((await call(agentCtx, "read_page", { page_id: clean.data.page_id })).data.text).toBe("Apex deck notes.");

    const keyed = await call(ctxOf(owner), "save_page", { space: direct.id, file_name: "env.txt", content_base64: b64(`GITHUB_TOKEN=${TOKEN}\n`), base_version: null, idempotency_key: newId("job") });
    await scan(keyed.data.page_id, 1);
    for (const as of ["text", "file", "link"]) {
      const r = await call(agentCtx, "read_page", { page_id: keyed.data.page_id, as });
      expect(r.data.error, `flagged, as ${as}`).toBe("credential-flagged");
      expect(JSON.stringify(r)).not.toContain(TOKEN);
    }
    expect((await call(agentCtx, "search", { query: "GITHUB_TOKEN" })).data.total).toBe(0);
    const mine = await call(ctxOf(owner), "read_page", { page_id: keyed.data.page_id });
    expect(mine.data.version).toMatchObject({ credential_flagged: true, file: { text: "read" } });
  });
});
