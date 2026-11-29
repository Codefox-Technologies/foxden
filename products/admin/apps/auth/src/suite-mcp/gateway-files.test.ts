import { describe, expect, it, vi } from "vitest";
import { fileToolResult } from "@codefox/shared/mcp/file-result.ts";
import { toWireResult } from "@codefox/shared/mcp/server.ts";
import { handleSuiteMessage, invokeScheduled, ToolCache, type GatewayDeps, type ScheduleStore } from "./gateway";
import {
  FILE_TOOLS,
  HANDLE_REQUEST_MAX_BYTES,
  INLINE_UPLOAD_MAX_BYTES,
  LIST_FILES_DEFAULT,
  LIST_FILES_MAX,
  MAX_FILE_BYTES,
  type FileStore,
  type SuiteFileMeta,
} from "./files";
import type { SourceFetch } from "./source-url";
import { clearReadCache, READ_PARSE_MAX_BYTES, reader } from "./file-content";
import { parseToolFilter } from "./toolsets";

/**
 * The gateway's files (`files.ts`) through `handleSuiteMessage`: the six tools,
 * handles in forwarded calls (direct, `foxden_call`, `foxden_batch`, a
 * scheduled run), capture of a product's file, and `resources/*` on both
 * revisions. The store is an in-memory fake that scopes every read to its
 * owner exactly as `modules/suite-files/service.ts` does; the database half is
 * the integration suite. Each attack is named in its test.
 */

const FENNEC = "https://fennec.test/api/mcp";
const CORSAC = "https://corsac.test/api/mcp";

interface Held {
  meta: SuiteFileMeta;
  owner: string;
  bytes: Buffer;
}

/** Every person's files, and a store per person that sees only their own. */
function world() {
  const files = new Map<string, Held>();
  let n = 0;
  const audit: Array<{ owner: string; action: string; id: string; purpose?: string }> = [];
  const storeFor = (owner: string, quotaLeft = Infinity): FileStore => {
    const own = (id: string) => {
      const f = files.get(id);
      return f && f.owner === owner ? f : null;
    };
    const make = (fileName: string, bytes: Buffer, source: SuiteFileMeta["source"], product?: string, tool?: string): SuiteFileMeta => ({
      id: `fil_${(++n).toString().padStart(4, "0")}`,
      fileName,
      mimeType: bytes.subarray(0, 4).toString("latin1") === "%PDF" ? "application/pdf" : "text/plain",
      size: bytes.length,
      sha256: "0".repeat(64),
      source,
      sourceProduct: product ?? null,
      sourceTool: tool ?? null,
      createdAt: new Date(1_800_000_000_000 + n).toISOString(),
      expiresAt: new Date(1_800_600_000_000).toISOString(),
    });
    return {
      async create(input) {
        const bytes = Buffer.from(input.bytes);
        if (bytes.length > MAX_FILE_BYTES) return { ok: false, code: "too_large" };
        if (bytes.length > quotaLeft) return { ok: false, code: "quota_exceeded", usedBytes: 1 };
        const meta = make(input.fileName, bytes, input.source, input.product, input.tool);
        files.set(meta.id, { meta, owner, bytes });
        audit.push({ owner, action: "created", id: meta.id });
        return { ok: true, file: meta };
      },
      async createPending(input) {
        const meta = make(input.fileName, Buffer.alloc(0), "upload");
        return { ok: true, file: meta, uploadUrl: `https://admin.test/api/suite/files/upload/${meta.id}.tok`, expiresAt: "2027-01-15T08:15:00.000Z" };
      },
      async read(id, purpose) {
        const f = own(id);
        if (!f) return null;
        audit.push({ owner, action: "read", id, purpose });
        return { file: f.meta, bytes: f.bytes };
      },
      async meta(id) {
        return own(id)?.meta ?? null;
      },
      async noteRead(file, purpose) {
        audit.push({ owner, action: "read", id: file.id, purpose });
      },
      async list({ limit, cursor }) {
        if (cursor === "bad") return { invalidCursor: true };
        const mine = [...files.values()].filter((f) => f.owner === owner).map((f) => f.meta).reverse();
        const start = cursor ? mine.findIndex((m) => m.id === cursor) + 1 : 0;
        const page = mine.slice(start, start + limit);
        return { files: page, nextCursor: start + limit < mine.length ? page[page.length - 1]!.id : null };
      },
      async remove(id) {
        if (!own(id)) return false;
        files.delete(id);
        audit.push({ owner, action: "deleted", id });
        return true;
      },
      async downloadUrl(id) {
        return own(id) ? { url: `https://admin.test/api/suite/files/download/${id}.tok`, expiresAt: "2027-01-15T08:15:00.000Z" } : null;
      },
    };
  };
  return { files, storeFor, audit };
}

/** A store that says its files are other than they are (a size, a type), to see what is decided from that alone. */
const claiming = (store: FileStore, claim: Partial<SuiteFileMeta>): FileStore => ({
  ...store,
  meta: async (id) => {
    const m = await store.meta(id);
    return m ? { ...m, ...claim } : null;
  },
});

type Sent = { url: string; name?: string; arguments?: Record<string, unknown> };

/** Fennec and Corsac as fake upstreams: each records what it was sent; Corsac can answer with a PDF. */
function products(opts: { listing?: Record<string, unknown[]> } = {}) {
  const sent: Sent[] = [];
  const pdf = Buffer.from("%PDF-1.7 signed contract");
  const impl = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { method: string; params?: { name?: string; arguments?: Record<string, unknown> } };
    const reply = (result: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200, headers: { "content-type": "application/json" } });
    if (body.method === "tools/list") return reply({ tools: opts.listing?.[url] ?? [{ name: "create_document", inputSchema: { type: "object" } }, { name: "download_document", inputSchema: { type: "object" } }] });
    sent.push({ url, ...(body.params ?? {}) });
    if (body.params?.name === "download_document") {
      return reply(toWireResult(fileToolResult({ bytes: pdf, mimeType: "application/pdf", fileName: "contract.pdf", url: "https://sign.test/d/1" }, { document_id: "doc_1" })));
    }
    return reply({ content: [{ type: "text", text: "ok" }] });
  }) as unknown as typeof fetch;
  return { impl, sent, pdf };
}

function deps(over: Partial<GatewayDeps> & { store?: FileStore } = {}): GatewayDeps {
  const { store, ...rest } = over;
  return {
    identityId: "idn_mo",
    reach: async () => ({
      upstreams: [
        { app: "fennec", prefix: "fennec", url: FENNEC },
        { app: "corsac", prefix: "corsac", url: CORSAC },
      ],
      skipped: [],
      admin: null,
    }),
    mint: async (app) => ({ ok: true, token: `jws-for-${app}` }),
    fetchImpl: products().impl,
    cache: new ToolCache(),
    listTimeoutMs: 200,
    callTimeoutMs: 200,
    ...(store ? { files: store } : {}),
    ...rest,
  };
}

type Block = { type: string; text?: string; uri?: string; resource?: { blob?: string; mimeType?: string } };
type Out = { result?: { content: Block[]; isError?: boolean; structuredContent?: Record<string, unknown> }; error?: { code: number; message: string } };

const call = (d: GatewayDeps, name: string, args: Record<string, unknown> = {}) =>
  handleSuiteMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, d) as Promise<Out>;
const rpc = (d: GatewayDeps, method: string, params: Record<string, unknown> = {}) =>
  handleSuiteMessage({ jsonrpc: "2.0", id: 2, method, params }, d) as Promise<{ result?: Record<string, unknown>; error?: { code: number; message: string } }>;
const text = (o: Out) => o.result?.content.map((c) => c.text ?? "").join("\n") ?? "";

describe("the file tools", () => {
  it("are listed in full and compact modes, each with true hints", async () => {
    const names = FILE_TOOLS.map((t) => t.name);
    const full = (await rpc(deps({ store: world().storeFor("idn_mo") }), "tools/list")).result as { tools: Array<{ name: string; annotations: Record<string, boolean> }> };
    const compact = (await rpc(deps({ compact: true, store: world().storeFor("idn_mo") }), "tools/list")).result as { tools: Array<{ name: string }> };
    for (const name of names) {
      expect(full.tools.map((t) => t.name)).toContain(name);
      expect(compact.tools.map((t) => t.name)).toContain(name);
    }
    const hints = Object.fromEntries(full.tools.filter((t) => names.includes(t.name)).map((t) => [t.name, t.annotations]));
    expect(hints.foxden_delete_file).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(hints.foxden_upload_file).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: true });
    for (const reader of ["foxden_download_file", "foxden_read_file", "foxden_list_files"]) expect(hints[reader]?.readOnlyHint).toBe(true);
  });

  it("advertise the resources capability on both revisions", async () => {
    const d = deps({ store: world().storeFor("idn_mo") });
    const init = await rpc(d, "initialize", { protocolVersion: "2025-06-18" });
    expect((init.result as { capabilities: Record<string, unknown> }).capabilities).toEqual({ tools: {}, prompts: {}, resources: {} });
    const discover = await rpc(d, "server/discover", { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } });
    expect((discover.result as { capabilities: Record<string, unknown> }).capabilities).toEqual({ tools: {}, prompts: {}, resources: {} });
  });

  it("upload text, base64, a URL, or hand out an upload URL; at most one way at once", async () => {
    const w = world();
    const d = deps({ store: w.storeFor("idn_mo"), fetchSource: async (): Promise<SourceFetch> => ({ ok: true, bytes: Buffer.from("fetched"), contentType: null, fileName: null }) });
    const asText = await call(d, "foxden_upload_file", { file_name: "a.txt", content_text: "hello" });
    expect(asText.result?.structuredContent).toMatchObject({ file_id: "fil_0001", handle: "foxden-file:fil_0001", size: 5, source: "upload" });
    expect(asText.result?.content.some((c) => c.type === "resource_link" && c.uri === "foxden://files/fil_0001")).toBe(true);
    const asB64 = await call(d, "foxden_upload_file", { file_name: "b.bin", content_base64: Buffer.from([1, 2, 3]).toString("base64") });
    expect(asB64.result?.structuredContent).toMatchObject({ size: 3 });
    const asUrl = await call(d, "foxden_upload_file", { file_name: "c.txt", source_url: "https://example.com/c.txt" });
    expect(asUrl.result?.structuredContent).toMatchObject({ source: "url", size: 7 });
    const pending = await call(d, "foxden_upload_file", { file_name: "big.zip" });
    expect(pending.result?.structuredContent).toMatchObject({ upload_method: "PUT" });
    expect(text(pending)).toMatch(/curl -T <path> "https:\/\/admin\.test\/api\/suite\/files\/upload\//);
    const both = await call(d, "foxden_upload_file", { file_name: "x", content_text: "a", source_url: "https://example.com" });
    expect(both.result?.isError).toBe(true);
  });

  it("refuses base64 over the inline limit, and base64 that is not base64", async () => {
    const d = deps({ store: world().storeFor("idn_mo") });
    const over = Buffer.alloc(INLINE_UPLOAD_MAX_BYTES + 1).toString("base64");
    expect(text(await call(d, "foxden_upload_file", { file_name: "x", content_base64: over }))).toMatch(/upload_url/);
    expect((await call(d, "foxden_upload_file", { file_name: "x", content_base64: "%%%not base64" })).result?.isError).toBe(true);
  });

  it("passes a source_url refusal (a metadata address) on, storing nothing", async () => {
    const w = world();
    const fetchSource = vi.fn(async (): Promise<SourceFetch> => ({ ok: false, code: "blocked", message: "source_url is not a public internet address, so it was not fetched." }));
    const res = await call(deps({ store: w.storeFor("idn_mo"), fetchSource }), "foxden_upload_file", { file_name: "x", source_url: "https://169.254.169.254/" });
    expect(res.result?.isError).toBe(true);
    expect(w.files.size).toBe(0);
  });

  it("write, list (newest first, paged), read, download and delete", async () => {
    const w = world();
    const d = deps({ store: w.storeFor("idn_mo") });
    await call(d, "foxden_write_file", { file_name: "one.md", content: "# One" });
    await call(d, "foxden_write_file", { file_name: "two.csv", content: "a,b\n1,2" });
    const page = await call(d, "foxden_list_files", { limit: 1 });
    const listed = page.result?.structuredContent as { files: Array<{ file_id: string }>; nextCursor: string };
    expect(listed.files.map((f) => f.file_id)).toEqual(["fil_0002"]);
    const next = await call(d, "foxden_list_files", { limit: 1, cursor: listed.nextCursor });
    expect((next.result?.structuredContent as { files: Array<{ file_id: string }> }).files.map((f) => f.file_id)).toEqual(["fil_0001"]);
    expect(text(await call(d, "foxden_read_file", { file_id: "fil_0001" }))).toContain("# One");
    const down = await call(d, "foxden_download_file", { file_id: "fil_0002" });
    const blob = down.result?.content.find((c) => c.type === "resource");
    expect(Buffer.from(blob!.resource!.blob!, "base64").toString()).toBe("a,b\n1,2");
    expect(down.result?.structuredContent).toMatchObject({ download_url: expect.stringContaining("/api/suite/files/download/") });
    expect(down.result?.content.some((c) => c.type === "resource_link")).toBe(true);
    expect((await call(d, "foxden_delete_file", { file_id: "fil_0001" })).result?.isError).toBeUndefined();
    expect((await call(d, "foxden_read_file", { file_id: "fil_0001" })).result?.isError).toBe(true);
  });

  it("answers another person's file id exactly as an unknown one, for every tool and for resources/read", async () => {
    const w = world();
    await call(deps({ store: w.storeFor("idn_eve") }), "foxden_write_file", { file_name: "eve.txt", content: "eve's secret" });
    const mo = deps({ store: w.storeFor("idn_mo") });
    for (const tool of ["foxden_read_file", "foxden_download_file", "foxden_delete_file"]) {
      const res = await call(mo, tool, { file_id: "fil_0001" });
      expect(res.result?.isError).toBe(true);
      expect(text(res)).not.toContain("secret");
    }
    expect(w.files.has("fil_0001")).toBe(true);
    const read = await rpc(mo, "resources/read", { uri: "foxden://files/fil_0001" });
    expect(read.error?.code).toBe(-32002);
    const list = await rpc(mo, "resources/list");
    expect((list.result as { resources: unknown[] }).resources).toEqual([]);
  });

  it("can be scheduled when they store or delete, never when they answer with a file", async () => {
    const store: ScheduleStore = { disabled: false, create: vi.fn(async () => ({ ok: false as const, code: "limit_reached" as const })), list: vi.fn(), setStatus: vi.fn() };
    const d = deps({ store: world().storeFor("idn_mo"), schedules: store });
    await call(d, "foxden_schedule", { tool: "foxden_write_file", arguments: { file_name: "a.md", content: "x" }, runAt: new Date(Date.now() + 3_600_000).toISOString() });
    expect(store.create).toHaveBeenCalledTimes(1);
    const refused = await call(d, "foxden_schedule", { tool: "foxden_download_file", arguments: { file_id: "fil_0001" }, repeat: { everyMinutes: 60 } });
    expect(text(refused)).toMatch(/does not keep/);
    const noUrl = await call(d, "foxden_schedule", { tool: "foxden_upload_file", arguments: { file_name: "a" }, runAt: new Date(Date.now() + 3_600_000).toISOString() });
    expect(text(noUrl)).toMatch(/upload URL/);
    expect(store.create).toHaveBeenCalledTimes(1);
  });

  it("never repeat a schedule that stores a file: one person's job would fill the organisation's shared quota", async () => {
    const store: ScheduleStore = { disabled: false, create: vi.fn(async () => ({ ok: false as const, code: "limit_reached" as const })), list: vi.fn(), setStatus: vi.fn() };
    const d = deps({ store: world().storeFor("idn_mo"), schedules: store });
    const once = new Date(Date.now() + 3_600_000).toISOString();
    const daily = { at: "09:00", days: ["weekdays"], timezone: "Europe/London" };
    for (const [tool, args] of [
      ["foxden_upload_file", { file_name: "feed.csv", source_url: "https://example.com/feed.csv" }],
      ["foxden_write_file", { file_name: "a.md", content: "x" }],
    ] as const) {
      for (const repeat of [{ everyMinutes: 60 }, daily]) {
        const refused = await call(d, "foxden_schedule", { tool, arguments: args, repeat });
        expect(refused.result?.isError).toBe(true);
        expect(text(refused)).toMatch(/cannot repeat on a schedule.*runAt/);
      }
      await call(d, "foxden_schedule", { tool, arguments: args, runAt: once });
    }
    expect(store.create).toHaveBeenCalledTimes(2);
    // Deleting frees space, so it may repeat.
    await call(d, "foxden_schedule", { tool: "foxden_delete_file", arguments: { file_id: "fil_0001" }, repeat: { everyMinutes: 60 } });
    expect(store.create).toHaveBeenCalledTimes(3);
  });

  it("decide from a file's size and type before fetching it: a download too big to attach, or a read that would be refused, reads nothing", async () => {
    const w = world();
    const base = w.storeFor("idn_mo");
    await base.create({ fileName: "big.pdf", bytes: Buffer.from("%PDF-1.7 small really"), source: "upload" });
    const reads = () => w.audit.filter((a) => a.action === "read").length;

    // Was: the whole file (up to 50 MB) was read, and audited, only for its bytes to be left out of the answer.
    const big = await call(deps({ store: claiming(base, { size: 40 * 1024 * 1024 }) }), "foxden_download_file", { file_id: "fil_0001" });
    expect(big.result?.isError).toBeUndefined();
    expect(big.result?.content.some((c) => c.type === "resource")).toBe(false);
    expect(big.result?.structuredContent).toMatchObject({ inline: false, download_url: expect.stringContaining("/download/fil_0001") });
    expect(reads()).toBe(0);

    const tooBig = await call(deps({ store: claiming(base, { size: READ_PARSE_MAX_BYTES + 1 }) }), "foxden_read_file", { file_id: "fil_0001" });
    expect(text(tooBig)).toMatch(/over the .* MB that can be read as text/);
    const binary = await call(deps({ store: claiming(base, { mimeType: "image/png" }) }), "foxden_read_file", { file_id: "fil_0001" });
    expect(text(binary)).toMatch(/no text to read here/);
    const pages = await call(deps({ store: claiming(base, { mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }) }), "foxden_read_file", { file_id: "fil_0001", pages: "1" });
    expect(text(pages)).toMatch(/pages applies only to a PDF/);
    expect(reads()).toBe(0);

    // A file that fits is still read, once, and audited.
    const small = await call(deps({ store: base }), "foxden_download_file", { file_id: "fil_0001" });
    expect(small.result?.content.some((c) => c.type === "resource")).toBe(true);
    expect(reads()).toBe(1);
  });
});

describe("handles: files move between products without passing through the model", () => {
  it("replace a whole-value foxden-file: argument with the file's base64 in a direct call, after an ownership check", async () => {
    const w = world();
    const store = w.storeFor("idn_mo");
    await call(deps({ store }), "foxden_write_file", { file_name: "c.txt", content: "the contract" });
    const p = products();
    const res = await call(deps({ store, fetchImpl: p.impl }), "corsac_create_document", { title: "T", pdf_base64: "foxden-file:fil_0001", note: "see foxden-file:fil_0001" });
    expect(res.result?.isError).toBeUndefined();
    expect(p.sent[0]?.arguments).toMatchObject({ title: "T", pdf_base64: Buffer.from("the contract").toString("base64"), note: "see foxden-file:fil_0001" });
    expect(w.audit.at(-1)).toMatchObject({ action: "read", purpose: "handle" });
  });

  it("refuses another person's handle without sending anything to the product", async () => {
    const w = world();
    await call(deps({ store: w.storeFor("idn_eve") }), "foxden_write_file", { file_name: "eve.txt", content: "eve's secret" });
    const p = products();
    const res = await call(deps({ store: w.storeFor("idn_mo"), fetchImpl: p.impl }), "corsac_create_document", { pdf_base64: "foxden-file:fil_0001" });
    expect(res.result?.isError).toBe(true);
    expect(text(res)).toMatch(/not one of your Foxden files/);
    expect(p.sent).toHaveLength(0);
  });

  it("expand inside foxden_call and nested arguments", async () => {
    const w = world();
    const store = w.storeFor("idn_mo");
    await call(deps({ store }), "foxden_write_file", { file_name: "c.txt", content: "abc" });
    const p = products();
    await call(deps({ store, fetchImpl: p.impl, compact: true }), "foxden_call", { tool: "fennec_create_document", arguments: { files: [{ data: "foxden-file:fil_0001" }] } });
    expect(p.sent[0]?.arguments).toEqual({ files: [{ data: Buffer.from("abc").toString("base64") }] });
  });

  it("a forged handle in a batch fails only its own call; the rest run with their files", async () => {
    const w = world();
    await call(deps({ store: w.storeFor("idn_eve") }), "foxden_write_file", { file_name: "eve.txt", content: "eve" });
    const store = w.storeFor("idn_mo");
    await call(deps({ store }), "foxden_write_file", { file_name: "mo.txt", content: "mo" });
    const p = products();
    const res = await call(deps({ store, fetchImpl: p.impl }), "foxden_batch", {
      calls: [
        { tool: "corsac_create_document", arguments: { pdf_base64: "foxden-file:fil_0002" } },
        { tool: "corsac_create_document", arguments: { pdf_base64: "foxden-file:fil_0001" } },
        { tool: "corsac_create_document", arguments: { pdf_base64: "foxden-file:fil_9999" } },
      ],
    });
    const summary = res.result?.structuredContent as { succeeded: number; results: Array<{ ok: boolean }> };
    expect(summary.results.map((r) => r.ok)).toEqual([true, false, false]);
    expect(p.sent.map((s) => s.arguments?.pdf_base64)).toEqual([Buffer.from("mo").toString("base64")]);
  });

  it("hold a whole request, a batch's calls together, to one file's worth of bytes", async () => {
    const w = world();
    const store = w.storeFor("idn_mo");
    const half = Buffer.alloc(Math.floor(HANDLE_REQUEST_MAX_BYTES / 2) + 1, 1);
    await store.create({ fileName: "a.bin", bytes: half, source: "upload" });
    await store.create({ fileName: "b.bin", bytes: half, source: "upload" });
    const p = products();
    const res = await call(deps({ store, fetchImpl: p.impl }), "foxden_batch", {
      calls: [
        { tool: "fennec_create_document", arguments: { pdf_base64: "foxden-file:fil_0001" } },
        { tool: "fennec_create_document", arguments: { pdf_base64: "foxden-file:fil_0002" } },
      ],
    });
    const summary = res.result?.structuredContent as { results: Array<{ ok: boolean; result: Out["result"] }> };
    expect(summary.results.filter((r) => r.ok)).toHaveLength(1);
    expect(JSON.stringify(summary)).toMatch(/send the calls that carry files one at a time/);
    expect(p.sent).toHaveLength(1);
  });

  it("check every handle's size against the budget before reading any: a refused file is never read, nor audited", async () => {
    // Was: each file's bytes were read (and audited as suite_file.read) before the budget was checked, so a
    // batch of 25 calls, 5 at a time, held hundreds of megabytes of files it was about to refuse.
    const w = world();
    const base = w.storeFor("idn_mo");
    for (const name of ["a", "b", "c", "d", "e"]) await base.create({ fileName: `${name}.pdf`, bytes: Buffer.from(`%PDF ${name}`), source: "upload" });
    const store = claiming(base, { size: Math.floor(HANDLE_REQUEST_MAX_BYTES / 2) + 1 });
    const reads = () => w.audit.filter((a) => a.action === "read" && a.purpose === "handle").map((a) => a.id);

    const p = products();
    const one = await call(deps({ store, fetchImpl: p.impl }), "fennec_create_document", { a: "foxden-file:fil_0001", b: "foxden-file:fil_0002" });
    expect(text(one)).toMatch(/send the calls that carry files one at a time/);
    expect(reads()).toEqual([]);
    expect(p.sent).toHaveLength(0);

    const res = await call(deps({ store, fetchImpl: p.impl }), "foxden_batch", {
      calls: ["fil_0001", "fil_0002", "fil_0003", "fil_0004", "fil_0005"].map((id) => ({ tool: "fennec_create_document", arguments: { pdf_base64: `foxden-file:${id}` } })),
    });
    const summary = res.result?.structuredContent as { results: Array<{ ok: boolean }> };
    expect(summary.results.filter((r) => r.ok)).toHaveLength(1);
    expect(reads()).toHaveLength(1);
    expect(p.sent).toHaveLength(1);
  });

  it("expand in a scheduled run too, as its creator", async () => {
    const w = world();
    const store = w.storeFor("idn_mo");
    await call(deps({ store }), "foxden_write_file", { file_name: "c.txt", content: "nightly" });
    const p = products();
    await invokeScheduled("corsac_create_document", { pdf_base64: "foxden-file:fil_0001" }, deps({ store, fetchImpl: p.impl }));
    expect(p.sent[0]?.arguments?.pdf_base64).toBe(Buffer.from("nightly").toString("base64"));
  });
});

describe("capture: a file a product returns is kept, and can be handed on", () => {
  it("adds codefox_file_id and a resource_link, leaving the product's own blocks as they were", async () => {
    const w = world();
    const store = w.storeFor("idn_mo");
    const p = products();
    const res = await call(deps({ store, fetchImpl: p.impl }), "corsac_download_document", { document_id: "doc_1" });
    const content = res.result!.content;
    expect(content[0]?.type).toBe("text");
    expect(content[1]?.type).toBe("resource");
    expect(Buffer.from(content[1]!.resource!.blob!, "base64")).toEqual(p.pdf);
    expect(content[2]).toMatchObject({ type: "resource_link", uri: "foxden://files/fil_0001", name: "contract.pdf" });
    expect(res.result?.structuredContent).toMatchObject({ document_id: "doc_1", fileName: "contract.pdf", codefox_file_id: "fil_0001" });
    expect(w.files.get("fil_0001")?.meta).toMatchObject({ source: "captured", sourceProduct: "corsac", sourceTool: "corsac_download_document" });

    // ...and the captured PDF goes to Fennec by handle, never through the model.
    await call(deps({ store, fetchImpl: p.impl }), "fennec_create_document", { content_base64: "foxden-file:fil_0001" });
    expect(p.sent.at(-1)?.arguments?.content_base64).toBe(p.pdf.toString("base64"));
  });

  it("does not add to structuredContent when the product declared an outputSchema; the link still carries the id", async () => {
    const w = world();
    const p = products({ listing: { [CORSAC]: [{ name: "download_document", inputSchema: { type: "object" }, outputSchema: { type: "object", additionalProperties: false } }] } });
    const d = deps({ store: w.storeFor("idn_mo"), fetchImpl: p.impl });
    await rpc(d, "tools/list");
    const res = await call(d, "corsac_download_document", {});
    expect(res.result?.structuredContent).not.toHaveProperty("codefox_file_id");
    expect(res.result?.content.some((c) => c.type === "resource_link" && c.uri === "foxden://files/fil_0001")).toBe(true);
  });

  it("adds nothing to structuredContent when the tool's listing is not cached and declares an outputSchema; the id is in content", async () => {
    // Was: a cache miss was taken for "no outputSchema", and codefox_file_id was added to a result a client
    // validates against the tool's schema (additionalProperties: false).
    const w = world();
    const p = products({ listing: { [CORSAC]: [{ name: "download_document", inputSchema: { type: "object" }, outputSchema: { type: "object", additionalProperties: false } }] } });
    const res = await call(deps({ store: w.storeFor("idn_mo"), fetchImpl: p.impl }), "corsac_download_document", {});
    expect(res.result?.structuredContent).not.toHaveProperty("foxden_file_id");
    expect(text(res)).toMatch(/foxden_file_id fil_0001/);
    expect(res.result?.content.some((c) => c.type === "resource_link" && c.uri === "foxden://files/fil_0001")).toBe(true);
  });

  it("adds nothing to structuredContent when the tool's listing cannot be read at all", async () => {
    const w = world();
    const p = products();
    const failingList = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { method: string };
      return body.method === "tools/list" ? new Response("down", { status: 503 }) : p.impl(url, init);
    }) as unknown as typeof fetch;
    const res = await call(deps({ store: w.storeFor("idn_mo"), fetchImpl: failingList }), "corsac_download_document", {});
    expect(res.result?.structuredContent).not.toHaveProperty("foxden_file_id");
    expect(text(res)).toMatch(/foxden_file_id fil_0001/);
  });

  it("keeps nothing on a read-only connection, which stores no file: the product's result passes through unchanged", async () => {
    // Was: a read-only connection hid and refused every file writer, yet a product's read still created a file.
    const w = world();
    const p = products({ listing: { [CORSAC]: [{ name: "download_document", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }] } });
    const filter = parseToolFilter(new URLSearchParams("readonly=true"));
    const res = await call(deps({ store: w.storeFor("idn_mo"), fetchImpl: p.impl, filter: filter.ok ? filter.filter : null }), "corsac_download_document", {});
    expect(res.result?.isError).toBeUndefined();
    expect(res.result?.content.map((c) => c.type)).toEqual(["text", "resource"]);
    expect(res.result?.structuredContent).not.toHaveProperty("codefox_file_id");
    expect(w.files.size).toBe(0);
  });

  it("says so, and passes the product's result on whole, when the organisation's quota is spent", async () => {
    const w = world();
    const p = products();
    const res = await call(deps({ store: w.storeFor("idn_mo", 0), fetchImpl: p.impl }), "corsac_download_document", {});
    expect(res.result?.content[1]?.type).toBe("resource");
    expect(text(res)).toMatch(/not kept in your Foxden files/);
    expect(res.result?.structuredContent).not.toHaveProperty("foxden_file_id");
  });

  it("keeps nothing without a store, and changes nothing", async () => {
    const p = products();
    const res = await call(deps({ fetchImpl: p.impl }), "corsac_download_document", {});
    expect(res.result?.content.map((c) => c.type)).toEqual(["text", "resource"]);
  });
});

describe("resources", () => {
  const MODERN = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };

  it("list the caller's files newest first, paged with nextCursor, and read one, on both revisions", async () => {
    const w = world();
    const store = w.storeFor("idn_mo");
    const d = deps({ store });
    await call(d, "foxden_write_file", { file_name: "a.md", content: "# A" });
    await store.create({ fileName: "b.pdf", bytes: Buffer.from("%PDF-1.4 b"), source: "upload" });
    for (const meta of [undefined, MODERN]) {
      const params = meta ? { _meta: meta } : {};
      const listed = (await rpc(d, "resources/list", params)).result as { resources: Array<{ uri: string; name: string }>; resultType?: string };
      expect(listed.resources.map((r) => r.uri)).toEqual(["foxden://files/fil_0002", "foxden://files/fil_0001"]);
      if (meta) expect(listed.resultType).toBe("complete");
      const textRead = (await rpc(d, "resources/read", { ...params, uri: "foxden://files/fil_0001" })).result as { contents: Array<{ text?: string }> };
      expect(textRead.contents[0]?.text).toBe("# A");
      const blobRead = (await rpc(d, "resources/read", { ...params, uri: "foxden://files/fil_0002" })).result as { contents: Array<{ blob?: string; mimeType: string }> };
      expect(blobRead.contents[0]).toMatchObject({ mimeType: "application/pdf", blob: Buffer.from("%PDF-1.4 b").toString("base64") });
    }
    const templates = (await rpc(d, "resources/templates/list")).result as { resourceTemplates: Array<{ uriTemplate: string }> };
    expect(templates.resourceTemplates[0]?.uriTemplate).toBe("foxden://files/{id}");
  });

  it("refuses a URI that is not one of the caller's files", async () => {
    const d = deps({ store: world().storeFor("idn_mo") });
    for (const uri of ["foxden://files/fil_0001", "file:///etc/passwd", "foxden://files/../x"]) {
      expect((await rpc(d, "resources/read", { uri })).error?.code).toBe(-32002);
    }
    expect((await rpc(d, "resources/list", { cursor: "bad" })).error?.code).toBe(-32602);
  });
});

describe("review fixes, 9 Nov 2026", () => {
  const FILE_CALLS: Array<[string, Record<string, unknown>]> = [
    ["foxden_upload_file", { file_name: "a.txt", content_text: "hello" }],
    ["foxden_download_file", { file_id: "fil_0001" }],
    ["foxden_read_file", { file_id: "fil_0001" }],
    ["foxden_write_file", { file_name: "b.md", content: "# B" }],
    ["foxden_list_files", {}],
    ["foxden_delete_file", { file_id: "fil_0001" }],
  ];

  it("hold every file tool to the fleet directive check: a parked key or an owner's directive stops it, and nothing is stored or deleted", async () => {
    // Was: the six file tools went straight to the store, past `enforce`, so parking a cfs_ key stopped every
    // product call but not an upload, a read or a delete.
    const w = world();
    const store = w.storeFor("idn_mo");
    await store.create({ fileName: "keep.txt", bytes: Buffer.from("kept"), source: "upload" });
    const records: Array<{ tool: string; outcome: string; errorCode: string | null; app: string; inProcess: boolean }> = [];
    const enforce = vi.fn(async () => "key_parked");
    const d = deps({ store, enforce, onCall: async (r) => void records.push(r) });
    for (const [tool, args] of FILE_CALLS) {
      const res = await call(d, tool, args);
      expect(res.result?.isError, tool).toBe(true);
      expect(text(res)).toBe("Refused: key_parked");
      expect(enforce).toHaveBeenLastCalledWith(tool);
    }
    expect(w.files.size).toBe(1);
    expect(w.audit.filter((a) => a.action !== "created")).toEqual([]);
    expect(records.map((r) => [r.tool, r.outcome, r.errorCode])).toEqual(FILE_CALLS.map(([tool]) => [tool, "refused", "key_parked"]));
    // A directive that cannot be read refuses too, as for a product call.
    const failing = deps({ store, enforce: async () => Promise.reject(new Error("db down")) });
    expect(text(await call(failing, "foxden_list_files"))).toBe("Refused: directive_unavailable");
  });

  it("record every file tool call in the fleet MCP call log, as a product call is, on a live call and a scheduled run", async () => {
    // Was: no onCall record, so file calls never reached recordAdminMcpCall or /mcp/activity.
    const w = world();
    const records: Array<{ tool: string; outcome: string; errorCode: string | null; app: string; inProcess: boolean; bytesIn: number; bytesOut: number }> = [];
    const d = deps({ store: w.storeFor("idn_mo"), enforce: async () => null, onCall: async (r) => void records.push(r) });
    await call(d, "foxden_write_file", { file_name: "a.md", content: "# A" });
    await call(d, "foxden_read_file", { file_id: "fil_9999" });
    await invokeScheduled("foxden_delete_file", { file_id: "fil_0001" }, d);
    expect(records.map((r) => [r.tool, r.outcome, r.errorCode])).toEqual([
      ["foxden_write_file", "succeeded", null],
      ["foxden_read_file", "failed", "tool_error"],
      ["foxden_delete_file", "succeeded", null],
    ]);
    for (const r of records) expect(r).toMatchObject({ app: "management", inProcess: false, bytesIn: expect.any(Number), bytesOut: expect.any(Number) });
    expect(records[0]!.bytesOut).toBeGreaterThan(0);
  });

  it("keep no file a product returns on a scheduled run, whose answer nobody sees", async () => {
    // Was: a repeating schedule of corsac_download_document kept a new file every run, filling the organisation's quota.
    const w = world();
    const p = products();
    const res = (await invokeScheduled("corsac_download_document", { document_id: "doc_1" }, deps({ store: w.storeFor("idn_mo"), fetchImpl: p.impl }))) as Out["result"];
    expect(res?.content.map((c) => c.type)).toEqual(["text", "resource"]);
    expect(res?.structuredContent).not.toHaveProperty("codefox_file_id");
    expect(w.files.size).toBe(0);
    // ...nor inside a scheduled batch.
    await invokeScheduled("foxden_batch", { calls: [{ tool: "corsac_download_document", arguments: {} }] }, deps({ store: w.storeFor("idn_mo"), fetchImpl: p.impl }));
    expect(w.files.size).toBe(0);
    // A live call still keeps it.
    await call(deps({ store: w.storeFor("idn_mo"), fetchImpl: p.impl }), "corsac_download_document", {});
    expect(w.files.size).toBe(1);
  });

  it("refuse on a job-sized toolset the file tools it does not list, rather than run them by name", async () => {
    // Was: ?toolset=fennec-sales left download, write and delete out of tools/list, yet ran each when called.
    const parsed = parseToolFilter(new URLSearchParams("toolset=fennec-sales"));
    if (!parsed.ok) throw new Error(parsed.message);
    const w = world();
    const store = w.storeFor("idn_mo");
    await store.create({ fileName: "keep.txt", bytes: Buffer.from("kept"), source: "upload" });
    const d = deps({ store, filter: parsed.filter });
    const listed = ((await rpc(d, "tools/list")).result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
    for (const [tool, args] of FILE_CALLS) {
      const res = await call(d, tool, args);
      if (listed.includes(tool)) {
        expect(res.result?.isError, tool).toBeUndefined();
      } else {
        expect(res.result?.isError, tool).toBe(true);
        expect(text(res)).toMatch(/Connect without \?apps, \?toolset and \?readonly/);
      }
    }
    expect(listed.filter((n) => n.startsWith("foxden_") && n.endsWith("_file"))).toEqual(["foxden_upload_file", "foxden_read_file"]);
    // The upload ran; the write and the delete did not.
    expect([...w.files.keys()]).toEqual(["fil_0001", "fil_0002"]);
    // Scheduling one it does not list is refused at scheduling time too.
    const schedules: ScheduleStore = { disabled: false, create: vi.fn(), list: vi.fn(), setStatus: vi.fn() };
    const scheduled = await call(deps({ store, filter: parsed.filter, schedules }), "foxden_schedule", {
      tool: "foxden_delete_file",
      arguments: { file_id: "fil_0001" },
      runAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(text(scheduled)).toMatch(/Connect without/);
    expect(schedules.create).not.toHaveBeenCalled();
    // A compact connection on the same set lists all six, and runs them.
    const compact = deps({ store, filter: parsed.filter, compact: true });
    const compactListed = ((await rpc(compact, "tools/list")).result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
    expect(compactListed).toContain("foxden_delete_file");
    expect((await call(compact, "foxden_delete_file", { file_id: "fil_0001" })).result?.isError).toBeUndefined();
  });

  it("refuse every file writer on a read-only connection, which lists none of them, and still run the readers", async () => {
    const parsed = parseToolFilter(new URLSearchParams("readonly=true"));
    if (!parsed.ok) throw new Error(parsed.message);
    const w = world();
    const store = w.storeFor("idn_mo");
    await store.create({ fileName: "keep.txt", bytes: Buffer.from("kept"), source: "upload" });
    for (const compact of [false, true]) {
      const d = deps({ store, filter: parsed.filter, compact });
      const listed = ((await rpc(d, "tools/list")).result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
      for (const [tool, args] of FILE_CALLS) {
        const res = await call(d, tool, args);
        const writer = ["foxden_upload_file", "foxden_write_file", "foxden_delete_file"].includes(tool);
        expect(listed.includes(tool), tool).toBe(!writer);
        expect(res.result?.isError === true, tool).toBe(writer);
        if (writer) expect(text(res)).toMatch(/Connect without/);
      }
    }
    expect([...w.files.keys()]).toEqual(["fil_0001"]);
  });

  it("parse a document once for every window of it, and still check the file is the caller's on every call", async () => {
    // Was: each foxden_read_file window read the whole file and parsed the whole document again.
    const w = world();
    const store = w.storeFor("idn_mo");
    await store.create({ fileName: "long.pdf", bytes: Buffer.from("%PDF-1.7 long"), source: "upload" });
    const parse = vi.fn(async () => ({ file: { kind: "pdf" as const, mime: "application/pdf", text: "x".repeat(250), truncated: false, hits: [] } }));
    const realRead = reader.read;
    reader.read = parse;
    try {
      const d = deps({ store });
      const first = await call(d, "foxden_read_file", { file_id: "fil_0001", max_chars: 100 });
      expect(first.result?.structuredContent).toMatchObject({ total_chars: 250, offset: 0, next_offset: 100 });
      const second = await call(d, "foxden_read_file", { file_id: "fil_0001", offset: 100, max_chars: 100 });
      expect(second.result?.structuredContent).toMatchObject({ offset: 100, next_offset: 200 });
      expect(parse).toHaveBeenCalledTimes(1);
      // Every window is audited as a read, the kept one too: the cache skips the bytes, never the record.
      expect(w.audit.filter((a) => a.action === "read")).toHaveLength(2);
      // Another person asking for the same id is not answered from what was kept.
      const eve = await call(deps({ store: w.storeFor("idn_eve") }), "foxden_read_file", { file_id: "fil_0001", offset: 100 });
      expect(eve.result?.isError).toBe(true);
      expect(text(eve)).not.toContain("xxx");
      // Nor is the owner, once the file is gone.
      await store.remove("fil_0001");
      expect((await call(d, "foxden_read_file", { file_id: "fil_0001", offset: 200 })).result?.isError).toBe(true);
      expect(parse).toHaveBeenCalledTimes(1);
    } finally {
      reader.read = realRead;
      clearReadCache();
    }
  });

  it("read a kept window with one metadata query: the ownership check, then the audit of exactly that file", async () => {
    // Was: a kept window called meta (the ownership check) and then noteRead, which read the file's metadata again.
    const w = world();
    const own = w.storeFor("idn_mo");
    await own.create({ fileName: "long.pdf", bytes: Buffer.from("%PDF-1.7 long"), source: "upload" });
    const metaCalls: string[] = [];
    const noted: SuiteFileMeta[] = [];
    const store: FileStore = {
      ...own,
      meta: async (id) => (metaCalls.push(id), own.meta(id)),
      noteRead: async (file, purpose) => (noted.push(file), own.noteRead(file, purpose)),
    };
    const realRead = reader.read;
    reader.read = vi.fn(async () => ({ file: { kind: "pdf" as const, mime: "application/pdf", text: "x".repeat(250), truncated: false, hits: [] } }));
    try {
      const d = deps({ store });
      await call(d, "foxden_read_file", { file_id: "fil_0001", max_chars: 100 });
      metaCalls.length = 0;
      const kept = await call(d, "foxden_read_file", { file_id: "fil_0001", offset: 100, max_chars: 100 });
      expect(kept.result?.isError).toBeUndefined();
      expect(metaCalls).toEqual(["fil_0001"]);
      expect(noted).toEqual([await own.meta("fil_0001")]);
      expect(w.audit.filter((a) => a.action === "read").map((a) => a.id)).toEqual(["fil_0001", "fil_0001"]);
    } finally {
      reader.read = realRead;
      clearReadCache();
    }
  });

  it("say a person's upload cap is the cap, not the quota", async () => {
    // Was: the store's too_many_pending was answered as the organisation's 1 GB limit, pointing at files to delete.
    const w = world();
    const store: FileStore = { ...w.storeFor("idn_mo"), createPending: async () => ({ ok: false, code: "too_many_pending", pending: 20 }) };
    const res = await call(deps({ store }), "foxden_upload_file", { file_name: "big.zip" });
    expect(res.result?.isError).toBe(true);
    expect(text(res)).toMatch(/20 uploads waiting/);
    expect(text(res)).not.toMatch(/GB limit/);
  });

  it("refuse a handle over the destination tool's own ceiling from its size alone, naming the limit", async () => {
    // Was: a 45 MB handle to fennec_add_document (Fennec takes 25 MB) was read, audited and sent as ~60 MB of base64
    // under the 50 MB request budget, only for Fennec to refuse it.
    const w = world();
    const base = w.storeFor("idn_mo");
    await base.create({ fileName: "big.pdf", bytes: Buffer.from("%PDF big"), source: "upload" });
    const p = products();
    const reads = () => w.audit.filter((a) => a.action === "read").length;
    const huge = claiming(base, { size: 45 * 1024 * 1024 });
    const fennec = await call(deps({ store: huge, fetchImpl: p.impl }), "fennec_add_document", { fileBase64: "foxden-file:fil_0001" });
    expect(text(fennec)).toMatch(/fennec_add_document takes a file of at most 25 MB, and foxden-file:fil_0001 is 45 MB\. Nothing was sent/);
    const corsac = await call(deps({ store: claiming(base, { size: 22 * 1024 * 1024 }), fetchImpl: p.impl }), "corsac_create_document", { pdf_base64: "foxden-file:fil_0001" });
    expect(text(corsac)).toMatch(/at most 21 MB/);
    expect(reads()).toBe(0);
    expect(p.sent).toHaveLength(0);
    // Under the ceiling it goes, and a tool with no known ceiling keeps the request budget.
    await call(deps({ store: claiming(base, { size: 20 * 1024 * 1024 }), fetchImpl: p.impl }), "fennec_add_document", { fileBase64: "foxden-file:fil_0001" });
    await call(deps({ store: huge, fetchImpl: p.impl }), "fennec_create_document", { data: "foxden-file:fil_0001" });
    expect(p.sent).toHaveLength(2);
  });

  it("clamp foxden_list_files' page size with the suite's clampLimit, the same default and maximum", async () => {
    const w = world();
    const store = w.storeFor("idn_mo");
    for (let i = 0; i < 3; i++) await store.create({ fileName: `${i}.txt`, bytes: Buffer.from("x"), source: "upload" });
    const list = vi.spyOn(store, "list");
    const d = deps({ store });
    for (const limit of [undefined, 0, -3, "junk", 2.7, "2", 1_000]) await call(d, "foxden_list_files", limit === undefined ? {} : { limit });
    expect(list.mock.calls.map((c) => c[0].limit)).toEqual([LIST_FILES_DEFAULT, LIST_FILES_DEFAULT, LIST_FILES_DEFAULT, LIST_FILES_DEFAULT, 2, 2, LIST_FILES_MAX]);
  });
});
