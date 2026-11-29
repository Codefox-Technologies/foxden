/**
 * The cross-product file fetch — the seam that lets Fennec show a Corsac PDF
 * without either product learning the other's storage, and without the identity
 * service being on the request path.
 *
 * Each `it` below pins one property that a mistake would make expensive. The
 * signing tests in particular name the attack they close: the estate has
 * already lost a week to a signature that covered too little (the access feed's
 * `%2C` bug), and this is the same construction in a second place.
 */

import { describe, expect, it, vi } from "vitest";
import {
  APP_HEADER,
  ORG_HEADER,
  REQUESTED_BY_HEADER,
  REQUESTED_BY_SIGNATURE_HEADER,
  fetchFile,
  fileFetchPayload,
  requestedByPayload,
  sha256Hex,
  verifyFileRequest,
} from "../src/contracts/files.ts";
import { SIGNATURE_HEADER, signBody } from "../src/contracts/hmac.ts";
import { TIMESTAMP_HEADER } from "../src/contracts/feed-client.ts";
import { fileRefSchema } from "../src/contracts/events.ts";

const SECRET = "the-pair-secret-shared-by-corsac-and-fennec";
const ORIGIN = "https://sign.codefox.ai";
const NOW = new Date("2026-08-24T12:00:00.000Z");
const BYTES = new TextEncoder().encode("%PDF-1.7 sealed contract");

async function ref(over: Record<string, unknown> = {}) {
  return fileRefSchema.parse({
    orgId: "org_codefox_ai",
    app: "corsac",
    objectId: "obj_sealed_1",
    filename: "SOW - Acme (signed).pdf",
    contentType: "application/pdf",
    bytes: BYTES.byteLength,
    sha256: await sha256Hex(BYTES),
    href: "https://sign.codefox.ai/api/files/obj_sealed_1",
    ...over,
  });
}

/** Records every request and answers with the bytes. */
function ownerStub(answer?: () => Response) {
  const calls: { url: string; headers: Headers; init: RequestInit }[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), headers: new Headers(init?.headers), init: init ?? {} });
    return (
      answer?.() ??
      new Response(BYTES, { status: 200, headers: { "content-type": "application/pdf" } })
    );
  });
  return { impl: impl as unknown as typeof fetch, calls };
}

/** The owner's side of the same request. */
function verify(call: { url: string; headers: Headers }, over: Record<string, unknown> = {}) {
  const url = new URL(call.url);
  return verifyFileRequest({
    pathWithQuery: url.pathname + url.search,
    headers: call.headers,
    secretFor: () => SECRET,
    allowedApps: ["fennec"],
    now: () => NOW,
    ...over,
  });
}

describe("fetchFile", () => {
  it("returns the bytes and their content type", async () => {
    const { impl } = ownerStub();
    const result = await fetchFile({
      ref: await ref(),
      app: "fennec",
      secret: SECRET,
      origin: ORIGIN,
      fetchImpl: impl,
      now: () => NOW,
    });
    expect(result).toMatchObject({ ok: true, contentType: "application/pdf" });
    if (result.ok) expect(new TextDecoder().decode(result.bytes)).toContain("sealed contract");
  });

  it("refuses bytes that do not hash to the ref — a swapped or truncated answer", async () => {
    const { impl } = ownerStub(() => new Response(new TextEncoder().encode("something else")));
    const result = await fetchFile({
      ref: await ref(),
      app: "fennec",
      secret: SECRET,
      origin: ORIGIN,
      fetchImpl: impl,
      now: () => NOW,
    });
    expect(result).toEqual({ ok: false, code: "hash_mismatch" });
  });

  it("is a no-op with no secret for that product rather than an unsigned request", async () => {
    const { impl, calls } = ownerStub();
    const result = await fetchFile({
      ref: await ref(),
      app: "fennec",
      secret: null,
      origin: ORIGIN,
      fetchImpl: impl,
      now: () => NOW,
    });
    expect(result).toEqual({ ok: false, code: "not_configured" });
    expect(calls).toHaveLength(0);
  });

  it("refuses an oversized ref before opening a connection", async () => {
    const { impl, calls } = ownerStub();
    const result = await fetchFile({
      ref: await ref({ bytes: 500 * 1024 * 1024 }),
      app: "fennec",
      secret: SECRET,
      origin: ORIGIN,
      fetchImpl: impl,
      now: () => NOW,
    });
    expect(result).toEqual({ ok: false, code: "too_large" });
    expect(calls).toHaveLength(0);
  });

  it("passes through only the owner's closed refusal codes", async () => {
    const { impl } = ownerStub(
      () => new Response(JSON.stringify({ error: "not_exportable" }), { status: 403 }),
    );
    expect(
      await fetchFile({
        ref: await ref(),
        app: "fennec",
        secret: SECRET,
        origin: ORIGIN,
        fetchImpl: impl,
        now: () => NOW,
      }),
    ).toEqual({ ok: false, code: "not_exportable" });
  });

  it("refuses to import arbitrary text from a chatty owner into its own logs", async () => {
    const { impl } = ownerStub(
      () => new Response(JSON.stringify({ error: "<script>alert(1)</script>" }), { status: 500 }),
    );
    expect(
      await fetchFile({
        ref: await ref(),
        app: "fennec",
        secret: SECRET,
        origin: ORIGIN,
        fetchImpl: impl,
        now: () => NOW,
      }),
    ).toEqual({ ok: false, code: "http_error" });
  });

  it("never throws on a transport failure", async () => {
    const impl = vi.fn(async () => {
      throw new Error("connect ECONNREFUSED");
    }) as unknown as typeof fetch;
    expect(
      await fetchFile({
        ref: await ref(),
        app: "fennec",
        secret: SECRET,
        origin: ORIGIN,
        fetchImpl: impl,
        now: () => NOW,
      }),
    ).toEqual({ ok: false, code: "transport_error" });
  });
});

describe("SSRF defences", () => {
  it("refuses an href that is not on the origin this consumer expects", async () => {
    // The attack: a misconfigured — or compromised — peer puts any host on the
    // internet, or inside the VPC, into a ref that arrives on a webhook. The
    // consumer would otherwise fetch it and hand the body back to its caller.
    const { impl, calls } = ownerStub();
    const result = await fetchFile({
      ref: await ref({ href: "http://169.254.169.254/latest/meta-data/" }),
      app: "fennec",
      secret: SECRET,
      origin: ORIGIN,
      fetchImpl: impl,
      now: () => NOW,
    });
    expect(result).toEqual({ ok: false, code: "origin_mismatch" });
    expect(calls).toHaveLength(0);
  });

  it("is not fooled by a host that merely starts with the expected one", async () => {
    const { impl, calls } = ownerStub();
    const result = await fetchFile({
      ref: await ref({ href: "https://sign.codefox.ai.evil.test/api/files/x" }),
      app: "fennec",
      secret: SECRET,
      origin: ORIGIN,
      fetchImpl: impl,
      now: () => NOW,
    });
    expect(result).toEqual({ ok: false, code: "origin_mismatch" });
    expect(calls).toHaveLength(0);
  });

  it("refuses a downgrade to http on the right host", async () => {
    const { impl } = ownerStub();
    expect(
      await fetchFile({
        ref: await ref({ href: "http://sign.codefox.ai/api/files/x" }),
        app: "fennec",
        secret: SECRET,
        origin: ORIGIN,
        fetchImpl: impl,
        now: () => NOW,
      }),
    ).toEqual({ ok: false, code: "origin_mismatch" });
  });

  it("never follows a redirect — the origin pin is checked once, on the URL we were given", async () => {
    const { impl, calls } = ownerStub();
    await fetchFile({
      ref: await ref(),
      app: "fennec",
      secret: SECRET,
      origin: ORIGIN,
      fetchImpl: impl,
      now: () => NOW,
    });
    // A `302` would move the request off the pinned origin after the check —
    // the pin defeated in one hop.
    expect(calls[0]!.init.redirect).toBe("error");
  });
});

describe("the body is capped before it is allocated", () => {
  it("refuses a declared length over the cap without reading the body", async () => {
    // `ref.bytes` is what the sender CLAIMS. This is what it actually sends.
    let pulls = 0;
    const impl = (async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            pulls += 1;
            controller.enqueue(new Uint8Array(4 * 1024 * 1024));
          },
        }),
        { status: 200, headers: { "content-length": String(200 * 1024 * 1024) } },
      )) as unknown as typeof fetch;

    const result = await fetchFile({
      ref: await ref(),
      app: "fennec",
      secret: SECRET,
      origin: ORIGIN,
      fetchImpl: impl,
      now: () => NOW,
    });
    expect(result).toEqual({ ok: false, code: "too_large" });
    // Refused on the declared length alone: the stream was never drained. (A
    // ReadableStream fills its one-chunk queue on construction, so `pulls` is
    // 1 rather than 0 — the point is that it is not 50.)
    expect(pulls).toBeLessThanOrEqual(1);
  });

  it("abandons a chunked body that declares no length and runs past the cap", async () => {
    // The case a content-length check cannot catch, and the one that OOMs a
    // consumer that only checks the size of what it already buffered.
    let pulls = 0;
    const impl = (async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            pulls += 1;
            // 4 MB a pull: the 50 MB cap is crossed well before this could
            // exhaust memory, and `cancel()` must stop the pulls.
            controller.enqueue(new Uint8Array(4 * 1024 * 1024));
          },
        }),
        { status: 200 },
      )) as unknown as typeof fetch;

    const result = await fetchFile({
      ref: await ref(),
      app: "fennec",
      secret: SECRET,
      origin: ORIGIN,
      fetchImpl: impl,
      now: () => NOW,
    });
    expect(result).toEqual({ ok: false, code: "too_large" });
    // Bounded: it stopped near the cap rather than reading forever.
    expect(pulls).toBeLessThanOrEqual(Math.ceil((50 * 1024 * 1024) / (4 * 1024 * 1024)) + 2);
  });
});

describe("the two ends agree", () => {
  it("a request the consumer signs is one the owner accepts", async () => {
    const { impl, calls } = ownerStub();
    await fetchFile({
      ref: await ref(),
      app: "fennec",
      secret: SECRET,
      origin: ORIGIN,
      requestedBy: "zoltan@codefox.ai",
      fetchImpl: impl,
      now: () => NOW,
    });
    expect(verify(calls[0]!)).toEqual({
      ok: true,
      app: "fennec",
      orgId: "org_codefox_ai",
      requestedBy: "zoltan@codefox.ai",
      requestedByVerified: true,
    });
  });

  it("carries the asking human only as audit — the owner gets it, and it proves nothing", async () => {
    const { impl, calls } = ownerStub();
    await fetchFile({
      ref: await ref(),
      app: "fennec",
      secret: SECRET,
      origin: ORIGIN,
      fetchImpl: impl,
      now: () => NOW,
    });
    // Absent when the consumer does not supply one: it is not part of the
    // signed string and nothing may depend on it.
    expect(calls[0]!.headers.get(REQUESTED_BY_HEADER)).toBeNull();
    expect(verify(calls[0]!)).toMatchObject({ ok: true, requestedBy: null });
  });
});

/**
 * Cape full review, security M11: the asking human rode in a header no signature covered, so the owner's access log
 * named whoever the request claimed. The consumer now signs it too, in a header of its own: an owner that does not
 * know the header still accepts the request exactly as before (the main signature's string is unchanged, so neither
 * end has to deploy first), and an owner that does logs the name as proven only when that signature checks.
 */
describe("the asking human is signed", () => {
  const send = async (requestedBy: string | null) => {
    const { impl, calls } = ownerStub();
    await fetchFile({ ref: await ref(), app: "fennec", secret: SECRET, origin: ORIGIN, requestedBy, fetchImpl: impl, now: () => NOW });
    return calls[0]!;
  };

  it("signs the name over the request's own timestamp, app, path and org", async () => {
    const call = await send("zoltan@codefox.ai");
    const ts = call.headers.get(TIMESTAMP_HEADER)!;
    expect(call.headers.get(REQUESTED_BY_SIGNATURE_HEADER)).toBe(
      signBody(requestedByPayload(ts, "fennec", "/api/files/obj_sealed_1", "org_codefox_ai", "zoltan@codefox.ai"), SECRET),
    );
    // The main signature is the string it always was: an owner on the old contract accepts this request unchanged.
    expect(call.headers.get(SIGNATURE_HEADER)).toBe(signBody(fileFetchPayload(ts, "fennec", "/api/files/obj_sealed_1", "org_codefox_ai"), SECRET));
  });

  it("is proven only when its own signature checks: a name swapped in transit, or one never signed, is a claim", async () => {
    const call = await send("zoltan@codefox.ai");
    call.headers.set(REQUESTED_BY_HEADER, "somebody-else@codefox.ai");
    expect(verify(call)).toMatchObject({ ok: true, requestedBy: "somebody-else@codefox.ai", requestedByVerified: false });
    const unsigned = await send("zoltan@codefox.ai");
    unsigned.headers.delete(REQUESTED_BY_SIGNATURE_HEADER);
    expect(verify(unsigned)).toMatchObject({ ok: true, requestedBy: "zoltan@codefox.ai", requestedByVerified: false });
  });
});

describe("verifyFileRequest", () => {
  /** A signed request built by hand, so each field can be corrupted alone. */
  function signed(over: { app?: string; org?: string; path?: string; ts?: string } = {}) {
    const app = over.app ?? "fennec";
    const org = over.org ?? "org_codefox_ai";
    const path = over.path ?? "/api/files/obj_sealed_1";
    const ts = over.ts ?? String(Math.floor(NOW.getTime() / 1000));
    return {
      url: `https://sign.codefox.ai${path}`,
      headers: new Headers({
        [APP_HEADER]: app,
        [ORG_HEADER]: org,
        [TIMESTAMP_HEADER]: ts,
        [SIGNATURE_HEADER]: signBody(
          fileFetchPayload(ts, app as "fennec", path, org),
          SECRET,
        ),
      }),
    };
  }

  it("accepts a well-formed request", () => {
    expect(verify(signed())).toMatchObject({ ok: true, app: "fennec" });
  });

  it("refuses an app this owner does not serve", () => {
    expect(verify(signed({ app: "recall" }))).toEqual({
      ok: false,
      code: "unknown_app",
      status: 403,
    });
  });

  it("refuses a request signed with another product's secret", () => {
    expect(verify(signed(), { secretFor: () => "a-different-products-secret" })).toEqual({
      ok: false,
      code: "bad_signature",
      status: 401,
    });
  });

  it("will not say which apps it holds a credential for", () => {
    // `not_configured` would be an enumeration oracle for an unauthenticated
    // caller. Same refusal as a wrong key.
    expect(verify(signed(), { secretFor: () => null })).toEqual({
      ok: false,
      code: "bad_signature",
      status: 401,
    });
  });

  it("refuses a signature replayed against a DIFFERENT object", () => {
    // The path is inside the signed string, and the path is where the object id
    // lives. Signing the timestamp alone would make one captured header good
    // for every file the owner holds.
    const call = signed();
    const url = new URL(call.url);
    expect(
      verifyFileRequest({
        pathWithQuery: "/api/files/obj_someone_elses",
        headers: call.headers,
        secretFor: () => SECRET,
        allowedApps: ["fennec"],
        now: () => NOW,
      }),
    ).toEqual({ ok: false, code: "bad_signature", status: 401 });
    expect(url.pathname).toBe("/api/files/obj_sealed_1");
  });

  it("refuses a signature replayed for a DIFFERENT org", () => {
    const call = signed();
    call.headers.set(ORG_HEADER, "org_someone_else");
    expect(verify(call)).toEqual({ ok: false, code: "bad_signature", status: 401 });
  });

  it("refuses a stale request", () => {
    expect(verify(signed({ ts: String(Math.floor(NOW.getTime() / 1000) - 3600) }))).toEqual({
      ok: false,
      code: "stale_request",
      status: 401,
    });
  });

  it("refuses a timestamp that is not an integer", () => {
    const call = signed();
    call.headers.set(TIMESTAMP_HEADER, "not-a-number");
    expect(verify(call)).toEqual({ ok: false, code: "bad_timestamp", status: 401 });
  });

  it("refuses a request with no signature at all", () => {
    const call = signed();
    call.headers.delete(SIGNATURE_HEADER);
    expect(verify(call)).toEqual({ ok: false, code: "bad_signature", status: 401 });
  });
});
