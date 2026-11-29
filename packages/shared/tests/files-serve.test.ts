/**
 * The owner's half of the file fetch, written once (`src/files/serve.ts`), driven by the requester's half
 * (`fetchFile`) end to end, so the two can never disagree about a signature, a status or a header.
 */

import { describe, expect, it } from "vitest";
import { fileRefSchema } from "../src/contracts/events.ts";
import { fetchFile, sha256Hex } from "../src/contracts/files.ts";
import { contentDisposition, serveSuiteFile, type ServeDecision } from "../src/files/serve.ts";

const LIBRARY_SECRET = "the-library-corsac-pair-secret-0123456789";
const FENNEC_SECRET = "the-corsac-fennec-pair-secret-0123456789x";
const ORIGIN = "https://sign.codefox.ai";
const ORG = "org_codefox_ai";
const PDF = new TextEncoder().encode("%PDF-1.7 sealed");

async function ref(over: Record<string, unknown> = {}) {
  return fileRefSchema.parse({
    orgId: ORG,
    app: "corsac",
    objectId: "art_1",
    filename: "SOW.pdf",
    contentType: "application/pdf",
    bytes: PDF.byteLength,
    sha256: await sha256Hex(PDF),
    href: `${ORIGIN}/api/files/art_1`,
    ...over,
  });
}

/** An owner route: Library and Fennec may read, `art_private` never leaves. */
function owner(readers: Record<string, string | null> = { library: LIBRARY_SECRET, fennec: FENNEC_SECRET }, decide?: (id: string) => ServeDecision) {
  const served: string[] = [];
  const fetchImpl = (async (url: URL | RequestInfo, init?: RequestInit) => {
    const request = new Request(String(url), init);
    const objectId = decodeURIComponent(new URL(request.url).pathname.split("/").pop()!);
    return serveSuiteFile({
      request,
      objectId,
      readers,
      orgId: ORG,
      log: (line) => served.push(line),
      resolve: async ({ objectId: id }) =>
        decide?.(id) ?? (id === "art_private" ? { ok: false, code: "not_exportable" } : id === "art_1" ? { ok: true, body: PDF, size: PDF.byteLength, contentType: "application/pdf", filename: "SOW, Acme é.pdf", disposition: "inline" } : { ok: false, code: "not_found" }),
    });
  }) as typeof fetch;
  return { fetchImpl, served };
}

describe("serveSuiteFile, through fetchFile", () => {
  it("serves a paired reader the bytes it hashed, and logs ids only", async () => {
    const { fetchImpl, served } = owner();
    const got = await fetchFile({ ref: await ref(), app: "library", secret: LIBRARY_SECRET, origin: ORIGIN, requestedBy: "ty@codefox.ai", fetchImpl });
    expect(got.ok && new TextDecoder().decode(got.bytes)).toBe("%PDF-1.7 sealed");
    expect(served).toEqual(["[files] served art_1 to library for ty@codefox.ai"]);
  });

  it("refuses one peer's secret used under another's name: Fennec's key cannot read as Library", async () => {
    const { fetchImpl } = owner();
    expect(await fetchFile({ ref: await ref(), app: "library", secret: FENNEC_SECRET, origin: ORIGIN, fetchImpl })).toEqual({ ok: false, code: "bad_signature" });
  });

  it("refuses an app that is not a reader, even with a well-formed request", async () => {
    const { fetchImpl } = owner({ library: LIBRARY_SECRET });
    expect(await fetchFile({ ref: await ref(), app: "fennec", secret: FENNEC_SECRET, origin: ORIGIN, fetchImpl })).toEqual({ ok: false, code: "unknown_app" });
  });

  it("says not_configured, the same on every product, when nobody is paired", async () => {
    const { fetchImpl } = owner({ library: null });
    expect(await fetchFile({ ref: await ref(), app: "library", secret: LIBRARY_SECRET, origin: ORIGIN, fetchImpl })).toEqual({ ok: false, code: "not_configured" });
  });

  it("refuses a request signed for another organisation before the owner is asked", async () => {
    let asked = false;
    const { fetchImpl } = owner(undefined, () => {
      asked = true;
      return { ok: false, code: "not_found" };
    });
    const other = await ref({ orgId: "org_other_com" });
    expect(await fetchFile({ ref: other, app: "library", secret: LIBRARY_SECRET, origin: ORIGIN, fetchImpl })).toEqual({ ok: false, code: "org_mismatch" });
    expect(asked).toBe(false);
  });

  it("passes the owner's refusal through as its code", async () => {
    const { fetchImpl } = owner();
    expect(await fetchFile({ ref: await ref({ objectId: "art_private", href: `${ORIGIN}/api/files/art_private` }), app: "library", secret: LIBRARY_SECRET, origin: ORIGIN, fetchImpl })).toEqual({ ok: false, code: "not_exportable" });
    expect(await fetchFile({ ref: await ref({ objectId: "art_gone", href: `${ORIGIN}/api/files/art_gone` }), app: "library", secret: LIBRARY_SECRET, origin: ORIGIN, fetchImpl })).toEqual({ ok: false, code: "not_found" });
  });

  it("answers with the suite's headers: never cached, never sniffed, sandboxed", async () => {
    const { fetchImpl } = owner();
    const r = await ref();
    let res: Response | null = null;
    await fetchFile({
      ref: r,
      app: "library",
      secret: LIBRARY_SECRET,
      origin: ORIGIN,
      fetchImpl: (async (u: URL | RequestInfo, i?: RequestInit) => (res = await fetchImpl(u, i)).clone()) as typeof fetch,
    });
    expect(res!.headers.get("cache-control")).toBe("private, no-store");
    expect(res!.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res!.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(res!.headers.get("content-length")).toBe(String(PDF.byteLength));
    expect(res!.headers.get("content-disposition")).toBe(`inline; filename="SOW, Acme _.pdf"; filename*=UTF-8''SOW%2C%20Acme%20%C3%A9.pdf`);
  });
});

describe("contentDisposition", () => {
  it("cannot be ended early by a name: no line break, quote or backslash reaches the plain form", () => {
    expect(contentDisposition('a"b\\c\r\nSet-Cookie: x.txt')).toBe(`attachment; filename="a_b_c  Set-Cookie: x.txt"; filename*=UTF-8''a%22b%5Cc%20%20Set-Cookie%3A%20x.txt`);
  });
});
