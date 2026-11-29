import { describe, expect, it } from "vitest";
import { providerStream } from "../src/integrations/api.ts";
import { ProviderApiError } from "../src/integrations/errors.ts";
import { driveDownload, driveGetFile, driveListFolder } from "../src/integrations/google-api.ts";
import { GOOGLE_FEATURES, featureScopes, googleScopesFor, grantedFeatures } from "../src/integrations/scopes.ts";

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** The tests drive the real functions through the global fetch, replaced for each. */
function withFetch(answers: Array<Response | Error>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const next = answers.shift();
    if (!next) throw new Error("fake fetch ran out of answers");
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { calls, restore: () => void (globalThis.fetch = original) };
}
const caught = (p: Promise<unknown>) => p.then(() => { throw new Error("expected a rejection"); }, (e: ProviderApiError) => e);

describe("driveImport feature", () => {
  it("is one read-only Drive scope", () => {
    expect(GOOGLE_FEATURES.driveImport.scopes).toEqual(["https://www.googleapis.com/auth/drive.readonly"]);
    expect(googleScopesFor(["driveImport"])).toEqual(["openid", "email", "https://www.googleapis.com/auth/drive.readonly"]);
    expect(featureScopes("google", "driveImport")).toHaveLength(1);
    expect(grantedFeatures("google", ["https://www.googleapis.com/auth/drive.readonly"])).toEqual(["driveImport"]);
  });
});

describe("Drive id validation", () => {
  it("refuses a bad id without a request", async () => {
    const { calls, restore } = withFetch([]);
    try {
      for (const bad of ["", "a'b", "x' in parents or 'y", "../files", "a b", "a/b", "a?b"]) {
        expect((await caught(driveGetFile("t", bad))).kind).toBe("invalid");
        expect((await caught(driveListFolder("t", bad))).kind).toBe("invalid");
        expect((await caught(driveDownload("t", bad))).kind).toBe("invalid");
      }
      expect(calls).toHaveLength(0);
    } finally {
      restore();
    }
  });
});

describe("driveGetFile and driveListFolder", () => {
  it("maps size, duration and shortcut fields", async () => {
    const { calls, restore } = withFetch([
      json(200, {
        id: "f1",
        name: "Call.mp4",
        mimeType: "video/mp4",
        size: "12345",
        modifiedTime: "2026-01-02T03:04:05Z",
        videoMediaMetadata: { durationMillis: "60000" },
      }),
      json(200, { id: "s1", name: "link", mimeType: "application/vnd.google-apps.shortcut", shortcutDetails: { targetId: "t1", targetMimeType: "audio/mpeg" } }),
    ]);
    try {
      const f = await driveGetFile("tok", "f1");
      expect(f).toEqual({ id: "f1", name: "Call.mp4", mimeType: "video/mp4", size: 12345, modifiedTime: "2026-01-02T03:04:05Z", durationMs: 60000 });
      const u = new URL(calls[0]!.url);
      expect(u.origin + u.pathname).toBe("https://www.googleapis.com/drive/v3/files/f1");
      expect(u.searchParams.get("supportsAllDrives")).toBe("true");
      expect(u.searchParams.get("fields")).toContain("videoMediaMetadata(durationMillis)");
      const s = await driveGetFile("tok", "s1");
      expect(s.shortcutTargetId).toBe("t1");
      expect(s.shortcutTargetMimeType).toBe("audio/mpeg");
      expect(s.size).toBeUndefined();
    } finally {
      restore();
    }
  });

  it("lists one page, excluding trash, with shared drives on", async () => {
    const { calls, restore } = withFetch([
      json(200, { files: [{ id: "a", name: "a.m4a", mimeType: "audio/mp4", size: "9" }], nextPageToken: "NEXT" }),
      json(200, {}),
    ]);
    try {
      const page = await driveListFolder("tok", "fold_1-X", { pageToken: "P1" });
      expect(page).toEqual({ files: [{ id: "a", name: "a.m4a", mimeType: "audio/mp4", size: 9 }], nextPageToken: "NEXT" });
      const u = new URL(calls[0]!.url);
      expect(u.searchParams.get("q")).toBe("'fold_1-X' in parents and trashed = false");
      expect(u.searchParams.get("pageSize")).toBe("1000");
      expect(u.searchParams.get("pageToken")).toBe("P1");
      expect(u.searchParams.get("supportsAllDrives")).toBe("true");
      expect(u.searchParams.get("includeItemsFromAllDrives")).toBe("true");
      expect(u.searchParams.get("fields")).toMatch(/^nextPageToken,files\(/);
      expect(await driveListFolder("tok", "fold_1-X")).toEqual({ files: [] });
    } finally {
      restore();
    }
  });
});

describe("driveDownload", () => {
  it("returns the live body with its length and type", async () => {
    const { calls, restore } = withFetch([
      new Response("hello", { status: 200, headers: { "content-length": "5", "content-type": "audio/mpeg" } }),
    ]);
    try {
      const out = await driveDownload("tok", "f1");
      expect(out.contentLength).toBe(5);
      expect(out.contentType).toBe("audio/mpeg");
      expect(await new Response(out.body).text()).toBe("hello");
      const u = new URL(calls[0]!.url);
      expect(u.searchParams.get("alt")).toBe("media");
      expect(u.searchParams.get("supportsAllDrives")).toBe("true");
      expect((calls[0]!.init!.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    } finally {
      restore();
    }
  });

  it("classifies failures by kind", async () => {
    const cases: Array<[Response, string]> = [
      [json(401, {}), "auth_revoked"],
      [json(403, { error: { errors: [{ reason: "insufficientFilePermissions" }] } }), "forbidden"],
      [json(404, {}), "not_found"],
    ];
    for (const [res, kind] of cases) {
      const { restore } = withFetch([res]);
      try {
        expect((await caught(driveDownload("t", "f1"))).kind).toBe(kind);
      } finally {
        restore();
      }
    }
  });

  it("retries a 429 and a 5xx before any body, and a quota 403 is rate_limited", async () => {
    const { calls, restore } = withFetch([
      json(403, { error: { errors: [{ reason: "userRateLimitExceeded" }] } }),
      json(503, {}),
      new Response("ok", { status: 200 }),
    ]);
    try {
      const out = await providerStream("google", "https://www.googleapis.com/drive/v3/files/x?alt=media", "t", { sleep: async () => {}, random: () => 0.5 });
      expect(await out.text()).toBe("ok");
      expect(calls).toHaveLength(3);
    } finally {
      restore();
    }
  });

  it("gives up after the policy's attempts with the last kind", async () => {
    const { calls, restore } = withFetch([json(429, {}), json(429, {}), json(429, {}), json(429, {})]);
    try {
      const err = await caught(providerStream("google", "https://www.googleapis.com/drive/v3/files/x", "t", { sleep: async () => {}, random: () => 0.5 }));
      expect(err.kind).toBe("rate_limited");
      expect(calls).toHaveLength(4);
    } finally {
      restore();
    }
  });
});

describe("providerStream", () => {
  const url = "https://www.googleapis.com/drive/v3/files/x?alt=media";

  it("refuses an off-origin URL", async () => {
    await expect(providerStream("google", "https://evil.example/x", "t")).rejects.toThrow(/off-origin/);
  });

  it("puts the deadline on the headers only, not the body", async () => {
    let ctlSignal: AbortSignal | undefined;
    const f = (async (_u: string, init?: RequestInit) => {
      ctlSignal = init!.signal!;
      return new Response("body", { status: 200 });
    }) as unknown as typeof fetch;
    const res = await providerStream("google", url, "t", { fetch: f, timeoutMs: 20 });
    await new Promise((r) => setTimeout(r, 60));
    expect(ctlSignal!.aborted).toBe(false);
    expect(await res.text()).toBe("body");
  });

  it("times out waiting for headers as a retryable transient error", async () => {
    const f = ((_u: string, init?: RequestInit) =>
      new Promise((_r, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason)))) as unknown as typeof fetch;
    const err = await caught(providerStream("google", url, "t", { fetch: f, timeoutMs: 10, retry: { baseMs: 0, maxAttempts: 2 }, sleep: async () => {} }));
    expect(err.kind).toBe("transient");
  });

  it("lets the caller's signal end an open body, and does not retry a caller abort", async () => {
    const caller = new AbortController();
    const f = (async (_u: string, init?: RequestInit) => {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          init!.signal!.addEventListener("abort", () => c.error(init!.signal!.reason));
        },
      });
      return new Response(body, { status: 200 });
    }) as unknown as typeof fetch;
    const res = await providerStream("google", url, "t", { fetch: f, signal: caller.signal });
    const reading = res.text();
    caller.abort(new Error("gone"));
    await expect(reading).rejects.toThrow("gone");

    let n = 0;
    const g = (async () => { n++; throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    const c2 = new AbortController();
    c2.abort();
    await expect(providerStream("google", url, "t", { fetch: g, signal: c2.signal })).rejects.toBeDefined();
    expect(n).toBe(0);
  });
});
