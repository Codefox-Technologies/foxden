/**
 * The filing rail: one signed, idempotent message per document version from any product to Library
 * (`src/contracts/library-filing.ts`). Each test names the mistake it stops.
 */

import { describe, expect, it } from "vitest";
import { sha256Hex } from "../src/contracts/files.ts";
import {
  SOURCE_HEADER,
  buildLibraryFiling,
  claimedFilingSource,
  fileToLibrary,
  filingId,
  filingKinds,
  libraryFilingSchema,
  signLibraryFiling,
  verifyLibraryFiling,
} from "../src/contracts/library-filing.ts";

const CORSAC_SECRET = "the-library-corsac-pair-secret-0123456789";
const FENNEC_SECRET = "the-library-fennec-pair-secret-0123456789";
const NOW = new Date("2026-11-03T12:00:00.000Z");
const PDF = new TextEncoder().encode("%PDF-1.7 sealed");

async function filing(over: Record<string, unknown> = {}) {
  return buildLibraryFiling({
    source: "corsac",
    orgId: "org_codefox_ai",
    document: { id: "doc_1", version: 1, title: "SOW, Acme", kind: "signed", url: "https://sign.codefox.ai/documents/doc_1", createdAt: NOW.toISOString(), note: null },
    visibility: "admins",
    client: null,
    file: {
      orgId: "org_codefox_ai",
      app: "corsac",
      objectId: "art_1",
      filename: "SOW, Acme.pdf",
      contentType: "application/pdf",
      bytes: PDF.byteLength,
      sha256: await sha256Hex(PDF),
      href: "https://sign.codefox.ai/api/files/art_1",
    },
    createdBy: { email: "ty@codefox.ai", name: "Ty" },
    emittedAt: NOW,
    ...over,
  });
}

const headersOf = (h: Record<string, string>) => new Headers(h);

describe("building a filing", () => {
  it("stamps the id from (source, document, version), so every retry is the same filing", async () => {
    const f = await filing();
    expect(f.id).toBe(filingId("corsac", "doc_1", 1));
    expect((await filing()).id).toBe(f.id);
    expect(f.type).toBe("suite.document.filed");
  });

  it("refuses a kind the product does not file, so a typo never invents a folder", async () => {
    await expect(filing({ document: { id: "doc_1", version: 1, title: "x", kind: "certificate", url: "https://sign.codefox.ai/d", createdAt: NOW.toISOString(), note: null } })).rejects.toThrow(/unknown_kind/);
    expect(filingKinds("corsac")).toEqual(["signed"]);
  });

  it("refuses a file another product owns: Corsac cannot hand Library a reference to Fennec's bytes", async () => {
    const f = await filing();
    await expect(filing({ file: { ...f.file, app: "fennec" } })).rejects.toThrow(/file_not_the_sources/);
  });

  it("refuses a file of another organisation", async () => {
    const f = await filing();
    await expect(filing({ file: { ...f.file, orgId: "org_other_com" } })).rejects.toThrow(/file_not_this_org/);
  });

  it("has no private rung: a private document cannot be described as a filing at all", async () => {
    await expect(filing({ visibility: "private" })).rejects.toThrow();
  });

  it("refuses an id that is not the filing's own, so a replayed id cannot shadow another version", async () => {
    const f = await filing();
    expect(libraryFilingSchema.safeParse({ ...f, id: filingId("corsac", "doc_1", 2) }).success).toBe(false);
  });
});

describe("signing", () => {
  it("verifies under the source's own pair secret and names the source", async () => {
    const body = JSON.stringify(await filing());
    const headers = headersOf(signLibraryFiling(body, "corsac", CORSAC_SECRET, () => NOW));
    expect(claimedFilingSource(headers)).toBe("corsac");
    expect(verifyLibraryFiling({ rawBody: body, headers, secret: CORSAC_SECRET, now: () => NOW })).toEqual({ ok: true });
  });

  it("does not verify under another product's secret: Fennec's credential cannot file as Corsac", async () => {
    const body = JSON.stringify(await filing());
    const headers = headersOf({ ...signLibraryFiling(body, "corsac", FENNEC_SECRET, () => NOW) });
    expect(verifyLibraryFiling({ rawBody: body, headers, secret: CORSAC_SECRET, now: () => NOW })).toEqual({ ok: false, code: "bad_signature" });
  });

  it("refuses a body changed after signing", async () => {
    const body = JSON.stringify(await filing());
    const headers = headersOf(signLibraryFiling(body, "corsac", CORSAC_SECRET, () => NOW));
    const swapped = body.replace("SOW, Acme", "SOW, Evil");
    expect(verifyLibraryFiling({ rawBody: swapped, headers, secret: CORSAC_SECRET, now: () => NOW })).toEqual({ ok: false, code: "bad_signature" });
  });

  it("refuses a replay outside the 300 s window", async () => {
    const body = JSON.stringify(await filing());
    const headers = headersOf(signLibraryFiling(body, "corsac", CORSAC_SECRET, () => NOW));
    const later = new Date(NOW.getTime() + 301_000);
    expect(verifyLibraryFiling({ rawBody: body, headers, secret: CORSAC_SECRET, now: () => later })).toEqual({ ok: false, code: "stale_request" });
  });

  it("reads no source from a header that names a product that does not file", () => {
    expect(claimedFilingSource(headersOf({ [SOURCE_HEADER]: "pulse" }))).toBeNull();
    expect(claimedFilingSource(headersOf({}))).toBeNull();
  });
});

describe("fileToLibrary", () => {
  const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("never throws: an outage, an error answer and an unreadable answer are each a retry", async () => {
    const f = await filing();
    const base = { filing: f, origin: "https://library.codefox.ai", secret: CORSAC_SECRET };
    expect(await fileToLibrary({ ...base, fetchImpl: async () => { throw new TypeError("fetch failed"); } })).toEqual({ status: "retry", reason: "TypeError" });
    expect(await fileToLibrary({ ...base, fetchImpl: async () => answer(503, { error: "no_manager" }) })).toEqual({ status: "retry", reason: "no_manager" });
    expect(await fileToLibrary({ ...base, fetchImpl: async () => answer(502, { error: "<script>" }) })).toEqual({ status: "retry", reason: "http_502" });
    expect(await fileToLibrary({ ...base, fetchImpl: async () => answer(200, { status: "maybe" }) })).toEqual({ status: "retry", reason: "unreadable_answer" });
  });
});
