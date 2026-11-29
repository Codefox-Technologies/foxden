import { describe, expect, it } from "vitest";
import {
  allowsLargeBody,
  bodyCapFor,
  FILE_BODY_TOOLS,
  LARGE_BODY_TOOLS,
  readSuiteBody,
  SUITE_BODY_MAX_BYTES,
  SUITE_FILE_BODY_MAX_BYTES,
  SUITE_LARGE_BODY_MAX_BYTES,
} from "./body";
import { CALL_TIMEOUT_MS, callTimeoutFor, LARGE_BODY_CALL_TIMEOUT_MS } from "./gateway";

/**
 * The suite route reads past nginx's old 1 MB only for a single
 * call to Fennec's two document uploads, whose file arrives as base64. Every
 * other body keeps the 1 MB it always had.
 */

const call = (name: string, fileBytes: number) =>
  JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: { companyId: "cmp_1", fileBase64: "A".repeat(fileBytes) } },
  });

const request = (body: string, headers: Record<string, string> = {}) =>
  new Request("https://admin.test/api/suite/mcp", { method: "POST", headers, body });

describe("readSuiteBody", () => {
  it("reads a small call to any tool, with or without a content type", async () => {
    const r = await readSuiteBody(request(call("fennec_list_deals", 10)));
    expect(r.ok && (r.body as { method: string }).method).toBe("tools/call");
  });

  it("reads a 3 MB call to either document tool past the 1 MB cap", async () => {
    for (const tool of LARGE_BODY_TOOLS) {
      const r = await readSuiteBody(request(call(tool, 3_000_000), { "content-type": "application/json" }));
      expect(r.ok, tool).toBe(true);
    }
  });

  it("refuses the same 3 MB to any other tool with 413", async () => {
    const r = await readSuiteBody(request(call("fennec_create_lead", 3_000_000)));
    expect(r).toEqual({ ok: false, status: 413 });
  });

  it("refuses a small body whose array is long enough to exhaust a schema parse (GHSA-mrhx-c7xc-m3w5)", async () => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "x", arguments: { ids: new Array(50_000).fill(0) } } });
    expect(body.length).toBeLessThan(SUITE_BODY_MAX_BYTES);
    expect(await readSuiteBody(request(body))).toEqual({ ok: false, status: 413 });
  });

  it("refuses a batch carrying a document call once it is over 1 MB", async () => {
    const batch = `[${call("fennec_add_document", SUITE_BODY_MAX_BYTES)}]`;
    expect(await readSuiteBody(request(batch))).toEqual({ ok: false, status: 413 });
  });

  it("refuses an oversized body that is not JSON with 413, and a small one with 400", async () => {
    expect(await readSuiteBody(request("x".repeat(SUITE_BODY_MAX_BYTES + 1)))).toEqual({ ok: false, status: 413 });
    expect(await readSuiteBody(request("not json"))).toEqual({ ok: false, status: 400 });
  });

  it("refuses a body over the ceiling with 413, even to a document tool", async () => {
    const r = await readSuiteBody(request(call("fennec_add_document", SUITE_LARGE_BODY_MAX_BYTES)));
    expect(r).toEqual({ ok: false, status: 413 });
  });

  it("refuses a declared length over the ceiling without reading a byte", async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>(
      { pull: () => void pulled++ },
      { highWaterMark: 0 },
    );
    const r = await readSuiteBody(
      new Request("https://admin.test/api/suite/mcp", {
        method: "POST",
        headers: { "content-length": String(SUITE_LARGE_BODY_MAX_BYTES + 1) },
        body,
        duplex: "half",
      } as RequestInit),
    );
    expect(r).toEqual({ ok: false, status: 413 });
    expect(pulled).toBe(0);
  });
});

describe("allowsLargeBody", () => {
  it("is a single tools/call naming one of the upload tools, nothing else", () => {
    expect(allowsLargeBody({ method: "tools/call", params: { name: "fennec_add_document_version" } })).toBe(true);
    expect(allowsLargeBody({ method: "tools/call", params: { name: "corsac_create_document" } })).toBe(true);
    expect(allowsLargeBody({ method: "tools/call", params: { name: "corsac_create_template" } })).toBe(true);
    expect(allowsLargeBody({ method: "tools/call", params: { name: "corsac_send_document" } })).toBe(false);
    expect(allowsLargeBody({ method: "tools/list", params: { name: "fennec_add_document" } })).toBe(false);
    expect(allowsLargeBody([{ method: "tools/call", params: { name: "fennec_add_document" } }])).toBe(false);
    expect(allowsLargeBody(null)).toBe(false);
  });

  it("is the same one call when a compact connection sends it as foxden_call, and only then", () => {
    const via = (name: string, tool: unknown) => ({ method: "tools/call", params: { name, arguments: { tool, arguments: {} } } });
    expect(allowsLargeBody(via("foxden_call", "fennec_add_document"))).toBe(true);
    expect(allowsLargeBody(via("foxden_call", "corsac_send_document"))).toBe(false);
    expect(allowsLargeBody(via("foxden_read", "library_read_page"))).toBe(false);
    expect(allowsLargeBody(via("foxden_batch", "fennec_add_document"))).toBe(false);
    expect(allowsLargeBody(via("foxden_call", 7))).toBe(false);
  });
});

describe("library_propose_edit", () => {
  it("takes a whole doc past the 1 MB cap, as library_save_page does, with the longer budget", async () => {
    // A 2 MB doc (LIBRARY_MAX_DOC_MB's default) as JSON: past the ordinary cap.
    const r = await readSuiteBody(request(call("library_propose_edit", 2 * 1024 * 1024)));
    expect(r.ok).toBe(true);
    expect(allowsLargeBody({ method: "tools/call", params: { name: "library_propose_edit" } })).toBe(true);
    expect(callTimeoutFor("library_propose_edit")).toBe(LARGE_BODY_CALL_TIMEOUT_MS);
    // Library's other new writes stay under the ordinary cap.
    expect(await readSuiteBody(request(call("library_comment", 2 * 1024 * 1024)))).toEqual({ ok: false, status: 413 });
  });
});

describe("callTimeoutFor", () => {
  it("gives the document uploads the longer upstream budget and everything else the usual one", () => {
    expect(callTimeoutFor("fennec_add_document")).toBe(LARGE_BODY_CALL_TIMEOUT_MS);
    expect(callTimeoutFor("corsac_create_document")).toBe(LARGE_BODY_CALL_TIMEOUT_MS);
    expect(callTimeoutFor("fennec_add_document_version")).toBe(LARGE_BODY_CALL_TIMEOUT_MS);
    expect(callTimeoutFor("fennec_list_deals")).toBe(CALL_TIMEOUT_MS);
  });
});

describe("the gateway's own file tools (9 Nov 2026)", () => {
  it("take a 10 MB inline file as base64, and no more than SUITE_FILE_BODY_MAX_BYTES", async () => {
    const inline = Math.ceil((10 * 1024 * 1024) / 3) * 4;
    for (const tool of FILE_BODY_TOOLS) {
      expect((await readSuiteBody(request(call(tool, inline)))).ok, tool).toBe(true);
      expect(await readSuiteBody(request(call(tool, SUITE_FILE_BODY_MAX_BYTES)))).toEqual({ ok: false, status: 413 });
      expect(bodyCapFor({ method: "tools/call", params: { name: tool } })).toBe(SUITE_FILE_BODY_MAX_BYTES);
    }
  });

  it("do not widen anything else: the other file tools and every ordinary tool keep 1 MB", async () => {
    for (const tool of ["foxden_read_file", "foxden_list_files", "foxden_batch", "fennec_list_deals"]) {
      expect(await readSuiteBody(request(call(tool, 2 * 1024 * 1024)))).toEqual({ ok: false, status: 413 });
    }
    expect(allowsLargeBody({ method: "tools/call", params: { name: "foxden_upload_file" } })).toBe(false);
    expect(callTimeoutFor("foxden_upload_file")).toBe(CALL_TIMEOUT_MS);
  });
});
