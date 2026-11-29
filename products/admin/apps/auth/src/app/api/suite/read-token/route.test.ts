import { beforeEach, describe, expect, it, vi } from "vitest";
import { signBody, signedGatewayPayload, verifySignature } from "@codefox/shared/contracts/hmac.ts";
import { DEFAULT_MAX_SKEW_SECONDS } from "@codefox/shared/contracts/feed-client.ts";
import { SUITE_READ_TOKEN_PATH, buildSuiteMintRequest, signSuiteMintRequest } from "@codefox/shared/contracts/suite-graph.ts";

/**
 * The gate on `POST /api/suite/read-token`: what reaches the minter at all.
 * Each attack is one test. The minting is `modules/suite-read/mint.test.ts`;
 * here it is a double that records whether it was reached.
 */

const LIBRARY_SECRET = "library-secret-at-least-32-chars-long";
const FENNEC_SECRET = "fennec-secret-at-least-32-chars-long!";

const secrets: Record<string, string | undefined> = {};
vi.mock("@/config/env", () => ({
  feedSecretFor: (app: string) => secrets[app] ?? null,
  verifyFeedSignature: (app: string, payload: string, header: string | null) => {
    const secret = secrets[app];
    return secret !== undefined && verifySignature(payload, secret, header);
  },
}));
vi.mock("@/db/client", () => ({ db: {} }));

const mintReaderTokens = vi.fn();
vi.mock("@/modules/suite-read/mint", () => ({ mintReaderTokens: (...args: unknown[]) => mintReaderTokens(...args) }));

const { POST } = await import("./route");

const REQUEST = buildSuiteMintRequest({
  appUserId: "usr_lib_ada",
  asks: [
    { app: "fennec", op: "may_see" },
    { app: "recall", op: "may_see" },
  ],
});
const ANSWER = { v: 1, answers: [{ app: "fennec", op: "may_see", refused: "not_linked" }, { app: "recall", op: "may_see", refused: "not_linked" }] };

/** A call signed exactly as Library signs it (`signSuiteMintRequest`), with any part replaceable. */
function call(opts: { raw?: string; body?: unknown; headers?: Record<string, string>; secret?: string; at?: Date } = {}): Request {
  const raw = opts.raw ?? JSON.stringify(opts.body ?? REQUEST);
  const signed = signSuiteMintRequest(raw, opts.secret ?? LIBRARY_SECRET, "library", () => opts.at ?? new Date());
  return new Request(`https://admin.example.com${SUITE_READ_TOKEN_PATH}`, { method: "POST", headers: { ...signed, ...opts.headers }, body: raw });
}

/** The headers of a call signed by hand: another app, another path. */
function signedAs(app: string, secret: string, path: string, raw: string): Record<string, string> {
  const ts = Math.floor(Date.now() / 1000).toString();
  return { "x-codefox-app": app, "x-codefox-timestamp": ts, "x-codefox-signature": signBody(signedGatewayPayload(ts, app, path, raw), secret) };
}

async function refusal(res: Response) {
  return { status: res.status, error: ((await res.json()) as { error: string }).error };
}

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  for (const k of Object.keys(secrets)) delete secrets[k];
  secrets.library = LIBRARY_SECRET;
  secrets.fennec = FENNEC_SECRET;
  mintReaderTokens.mockResolvedValue(ANSWER);
});

describe("POST /api/suite/read-token", () => {
  it("hands a call Library signed to the minter, as Library, and answers what it minted", async () => {
    const res = await POST(call());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(ANSWER);
    expect(mintReaderTokens).toHaveBeenCalledWith({}, "library", REQUEST);
  });

  it("refuses an app that may not ask, even one signing correctly with its own secret (attack: Fennec minting for itself)", async () => {
    const raw = JSON.stringify(REQUEST);
    const res = await POST(new Request(`https://admin.example.com${SUITE_READ_TOKEN_PATH}`, {
      method: "POST",
      headers: signedAs("fennec", FENNEC_SECRET, SUITE_READ_TOKEN_PATH, raw),
      body: raw,
    }));
    expect(await refusal(res)).toEqual({ status: 403, error: "unknown_requester" });
    expect(mintReaderTokens).not.toHaveBeenCalled();
  });

  it("refuses a header that names no app", async () => {
    expect(await refusal(await POST(call({ headers: { "x-codefox-app": "not-an-app" } })))).toEqual({ status: 400, error: "unknown_app" });
  });

  it("refuses when this box holds no secret for Library", async () => {
    delete secrets.library;
    expect(await refusal(await POST(call()))).toEqual({ status: 503, error: "not_configured" });
  });

  it("refuses a bad signature: the wrong secret, or a tampered body", async () => {
    expect(await refusal(await POST(call({ secret: FENNEC_SECRET })))).toEqual({ status: 401, error: "bad_signature" });
    const signed = signSuiteMintRequest(JSON.stringify(REQUEST), LIBRARY_SECRET, "library");
    const tampered = JSON.stringify(buildSuiteMintRequest({ appUserId: "usr_lib_someone_else", asks: REQUEST.asks }));
    const res = await POST(new Request(`https://admin.example.com${SUITE_READ_TOKEN_PATH}`, { method: "POST", headers: signed, body: tampered }));
    expect(await refusal(res)).toEqual({ status: 401, error: "bad_signature" });
    expect(mintReaderTokens).not.toHaveBeenCalled();
  });

  it("refuses a replay: a captured call after the window, and an AI gateway signature replayed here", async () => {
    const captured = new Date(Date.now() - (DEFAULT_MAX_SKEW_SECONDS + 5) * 1000);
    expect(await refusal(await POST(call({ at: captured })))).toEqual({ status: 401, error: "stale_request" });

    const raw = JSON.stringify(REQUEST);
    const res = await POST(new Request(`https://admin.example.com${SUITE_READ_TOKEN_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...signedAs("library", LIBRARY_SECRET, "/api/llm/complete", raw) },
      body: raw,
    }));
    expect(await refusal(res)).toEqual({ status: 401, error: "bad_signature" });
    expect(mintReaderTokens).not.toHaveBeenCalled();
  });

  it("refuses a timestamp that is not one", async () => {
    expect(await refusal(await POST(call({ headers: { "x-codefox-timestamp": "soon" } })))).toEqual({ status: 401, error: "bad_timestamp" });
  });

  it("refuses an unknown op, an unknown product, too many asks and a body that is not JSON, all signed", async () => {
    const bodies = [
      { ...REQUEST, asks: [{ app: "fennec", op: "delete" }] },
      { ...REQUEST, asks: [{ app: "pampas", op: "may_see" }] },
      { ...REQUEST, asks: [{ app: "fennec", op: "find" }, { app: "fennec", op: "may_see" }, { app: "recall", op: "find" }, { app: "corsac", op: "find" }] },
      { ...REQUEST, appUserId: undefined },
    ];
    for (const body of bodies) expect(await refusal(await POST(call({ body })))).toEqual({ status: 400, error: "invalid_body" });
    expect(await refusal(await POST(call({ raw: "{not json" })))).toEqual({ status: 400, error: "invalid_body" });
    expect(mintReaderTokens).not.toHaveBeenCalled();
  });

  it("refuses a large body before reading it", async () => {
    expect(await refusal(await POST(call({ headers: { "content-length": "5000000" } })))).toEqual({ status: 413, error: "invalid_body" });
  });

  it("logs a refusal without the person, the body or the signature", async () => {
    await POST(call({ secret: FENNEC_SECRET }));
    expect(warn).toHaveBeenCalledWith("[suite-read] refused code=bad_signature status=401");
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/usr_lib_ada|sha256=/);
  });
});
