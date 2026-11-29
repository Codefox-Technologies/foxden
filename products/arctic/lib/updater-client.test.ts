import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { requestUpdate, updaterConfigured, updaterStatus } from "./updater-client";

const VALID_TAG = "a".repeat(40);

const ENV = {
  ARCTIC_UPDATER_URL: "http://updater:9010",
  ARCTIC_UPDATER_SECRET: "test-secret",
};

/** Recompute what updater-client.ts should have signed, independently. */
function expectedSignature(timestamp: string, body: string, secret: string): string {
  const payload = `${timestamp}.arctic-updater./apply.${body}`;
  return "sha256=" + createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

describe("updaterConfigured", () => {
  it("is true only when both URL and secret are set", () => {
    expect(updaterConfigured(ENV)).toBe(true);
    expect(updaterConfigured({ ARCTIC_UPDATER_URL: "http://updater:9010" })).toBe(false);
    expect(updaterConfigured({ ARCTIC_UPDATER_SECRET: "s" })).toBe(false);
    expect(updaterConfigured({})).toBe(false);
  });
});

describe("not configured — fail closed with zero network calls", () => {
  it("updaterStatus returns null without unset URL", async () => {
    const fetchImpl = vi.fn();
    const result = await updaterStatus({ ARCTIC_UPDATER_SECRET: "s" }, fetchImpl);
    expect(result).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("updaterStatus returns null with unset secret", async () => {
    const fetchImpl = vi.fn();
    const result = await updaterStatus({ ARCTIC_UPDATER_URL: "http://updater:9010" }, fetchImpl);
    expect(result).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("requestUpdate refuses honestly without unset URL, never probing a guessed default", async () => {
    const fetchImpl = vi.fn();
    const result = await requestUpdate(VALID_TAG, { ARCTIC_UPDATER_SECRET: "s" }, fetchImpl);
    expect(result).toEqual({ ok: false, error: "One-click update is not enabled on this install." });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("requestUpdate refuses honestly with unset secret", async () => {
    const fetchImpl = vi.fn();
    const result = await requestUpdate(VALID_TAG, { ARCTIC_UPDATER_URL: "http://updater:9010" }, fetchImpl);
    expect(result).toEqual({ ok: false, error: "One-click update is not enabled on this install." });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("requestUpdate", () => {
  it("rejects a tag that isn't a 40-char hex SHA before ever signing or fetching", async () => {
    const fetchImpl = vi.fn();
    const result = await requestUpdate("not-a-sha", ENV, fetchImpl);
    expect(result).toEqual({ ok: false, error: "That is not a version this install can run." });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("signs the request exactly as hmac.ts's signedGatewayPayload defines, and the timestamp header matches", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 202 }));

    const before = Date.now();
    const result = await requestUpdate(VALID_TAG, ENV, fetchImpl);
    const after = Date.now();

    expect(result).toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://updater:9010/apply");

    const headers = init.headers as Record<string, string>;
    const timestamp = headers["x-codefox-timestamp"];
    expect(timestamp).toBeDefined();
    const ts = Number(timestamp);
    expect(ts).toBeGreaterThanOrEqual(before);
    expect(ts).toBeLessThanOrEqual(after);

    const body = init.body as string;
    expect(body).toBe(JSON.stringify({ tag: VALID_TAG }));

    const expected = expectedSignature(timestamp, body, ENV.ARCTIC_UPDATER_SECRET);
    expect(headers["x-codefox-signature"]).toBe(expected);
  });

  it("passes a sidecar's 409 error sentence through unchanged", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: "An update is already running." }), { status: 409 }),
    );
    const result = await requestUpdate(VALID_TAG, ENV, fetchImpl);
    expect(result).toEqual({ ok: false, error: "An update is already running." });
  });

  it("falls back to a generic message on a non-2xx response with no parsable error", async () => {
    const fetchImpl = vi.fn(async () => new Response("not json", { status: 500 }));
    const result = await requestUpdate(VALID_TAG, ENV, fetchImpl);
    expect(result).toEqual({ ok: false, error: "The updater service did not answer." });
  });

  it("reports the same honest sentence on a connection error or timeout", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const result = await requestUpdate(VALID_TAG, ENV, fetchImpl);
    expect(result).toEqual({ ok: false, error: "The updater service did not answer." });
  });
});

describe("updaterStatus", () => {
  it("parses the 200 journal", async () => {
    const journal = { state: "idle" as const };
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(journal), { status: 200 }));
    const result = await updaterStatus(ENV, fetchImpl);
    expect(result).toEqual(journal);
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://updater:9010/status",
      expect.objectContaining({
        headers: { "x-arctic-updater-secret": ENV.ARCTIC_UPDATER_SECRET },
      }),
    );
  });

  it("returns null on a non-200 (e.g. bad secret)", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }));
    const result = await updaterStatus(ENV, fetchImpl);
    expect(result).toBeNull();
  });

  it("returns null rather than throwing on a connection error", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const result = await updaterStatus(ENV, fetchImpl);
    expect(result).toBeNull();
  });
});

describe("module resolution", () => {
  it("loads with the required .ts specifier on the shared hmac import", () => {
    // The build enforces the specifier itself (packages/shared/AGENTS.md rule
    // 1: a `.js` specifier for a `.ts`-only file resolves under tsc/tsx but
    // silently fails under every bundler). All this asserts is that the
    // module — and by extension its `@codefox/shared/contracts/hmac.ts`
    // import — resolved and loaded at all under the vitest alias.
    expect(typeof requestUpdate).toBe("function");
    expect(typeof updaterStatus).toBe("function");
    expect(typeof updaterConfigured).toBe("function");
  });
});
