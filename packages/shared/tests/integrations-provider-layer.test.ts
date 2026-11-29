import { describe, expect, it } from "vitest";
import { providerBytes, providerJson, assertProviderUrl, mapLimit } from "../src/integrations/api.ts";
import { ProviderApiError, classifyStatus, parseRetryAfter, providerReason } from "../src/integrations/errors.ts";
import { googleConnectConfig, microsoftConnectConfig, providerStatus } from "../src/integrations/config.ts";
import { googleScopesFor, microsoftScopesFor, grantedFeatures, featureScopes } from "../src/integrations/scopes.ts";
import { googleListEventsAll, googleFreeBusy, googleInsertEvent } from "../src/integrations/google-api.ts";
import { graphAll, graphMe, graphNextLink } from "../src/integrations/graph-api.ts";

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** A fetch that answers from a queue and records the calls. */
function fakeFetch(...answers: Array<Response | Error>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const next = answers.shift();
    if (!next) throw new Error("fake fetch ran out of answers");
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { f, calls };
}
const caught = (p: Promise<unknown>) => p.then(() => { throw new Error("expected a rejection"); }, (e: ProviderApiError) => e);
const noWait = { sleep: async () => {}, random: () => 0.5 };

describe("error taxonomy", () => {
  it("names the kind from the status and the provider's reason", () => {
    expect(classifyStatus("google", 401, null)).toBe("auth_revoked");
    expect(classifyStatus("google", 429, null)).toBe("rate_limited");
    expect(classifyStatus("google", 403, "rateLimitExceeded")).toBe("rate_limited");
    expect(classifyStatus("google", 403, "insufficientPermissions")).toBe("forbidden");
    // Graph has no quota-by-403: a 403 is always a no.
    expect(classifyStatus("microsoft", 403, "rateLimitExceeded")).toBe("forbidden");
    expect(classifyStatus("microsoft", 404, "ErrorItemNotFound")).toBe("not_found");
    expect(classifyStatus("google", 410, null)).toBe("not_found");
    expect(classifyStatus("google", 503, null)).toBe("transient");
    expect(classifyStatus("google", 400, null)).toBe("invalid");
  });

  it("reads the reason out of each provider's error document", () => {
    expect(providerReason("google", JSON.stringify({ error: { errors: [{ reason: "rateLimitExceeded" }] } }))).toBe("rateLimitExceeded");
    expect(providerReason("google", JSON.stringify({ error: { status: "RESOURCE_EXHAUSTED" } }))).toBe("RESOURCE_EXHAUSTED");
    expect(providerReason("microsoft", JSON.stringify({ error: { code: "InvalidAuthenticationToken" } }))).toBe("InvalidAuthenticationToken");
    expect(providerReason("google", "<html>bad gateway</html>")).toBeNull();
  });

  it("parses Retry-After as seconds or a date", () => {
    expect(parseRetryAfter("7")).toBe(7000);
    expect(parseRetryAfter("Wed, 21 Oct 2026 07:28:05 GMT", Date.parse("Wed, 21 Oct 2026 07:28:00 GMT"))).toBe(5000);
    expect(parseRetryAfter("soon")).toBeUndefined();
    expect(parseRetryAfter(null)).toBeUndefined();
  });
});

describe("providerJson", () => {
  it("retries a 429 with the server's Retry-After as the floor, then returns the answer", async () => {
    const { f, calls } = fakeFetch(json(429, { error: { code: "TooManyRequests" } }, { "retry-after": "2" }), json(200, { ok: true }));
    const waits: number[] = [];
    const out = await providerJson<{ ok: boolean }>("microsoft", "https://graph.microsoft.com/v1.0/me", "tok", {
      fetch: f,
      sleep: async (ms) => void waits.push(ms),
      random: () => 0.5,
    });
    expect(out).toEqual({ ok: true });
    expect(calls).toHaveLength(2);
    expect(waits[0]).toBeGreaterThanOrEqual(2000);
    expect((calls[0]!.init!.headers as Record<string, string>).Authorization).toBe("Bearer tok");
  });

  it("retries a timeout and a 5xx, and gives up after the policy's attempts with the last error", async () => {
    const timeout = Object.assign(new Error("deadline"), { name: "TimeoutError" });
    const { f, calls } = fakeFetch(timeout, json(503, {}), json(503, {}), json(502, {}));
    const err = await caught(providerJson("google", "https://www.googleapis.com/calendar/v3/x", "t", { fetch: f, ...noWait }));
    expect(err).toBeInstanceOf(ProviderApiError);
    expect(err.kind).toBe("transient");
    expect(err.status).toBe(502);
    expect(calls).toHaveLength(4);
  });

  it("does not retry what waiting cannot fix", async () => {
    for (const [status, kind] of [[401, "auth_revoked"], [403, "forbidden"], [404, "not_found"], [400, "invalid"]] as const) {
      const { f, calls } = fakeFetch(json(status, { error: { message: "no" } }));
      const err = await caught(providerJson("google", "https://www.googleapis.com/calendar/v3/x", "t", { fetch: f, ...noWait }));
      expect(err.kind).toBe(kind);
      expect(calls).toHaveLength(1);
    }
  });

  it("leads the message with the status, which the old rate-limit string matches expect", async () => {
    const { f } = fakeFetch(json(429, {}), json(429, {}), json(429, {}), json(429, {}));
    const err = await caught(providerJson("google", "https://www.googleapis.com/calendar/v3/x?q=secret", "t", { fetch: f, ...noWait }));
    expect(err.message).toContain("429");
    expect(err.message).not.toContain("secret"); // the query string stays out of the message
  });

  it("refuses to send a token off-origin (the attack: a paging link that points elsewhere)", async () => {
    const { f, calls } = fakeFetch(json(200, {}));
    await expect(providerJson("google", "https://evil.example/steal", "t", { fetch: f })).rejects.toThrow(/off-origin/);
    await expect(providerJson("microsoft", "https://www.googleapis.com/x", "t", { fetch: f })).rejects.toThrow(/off-origin/);
    expect(calls).toHaveLength(0);
    expect(() => assertProviderUrl("google", "https://gmail.googleapis.com/gmail/v1/users/me/messages")).not.toThrow();
  });

  it("reads a binary answer through the same origin check and error mapping", async () => {
    const { f } = fakeFetch(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    expect(new Uint8Array(await providerBytes("microsoft", "https://graph.microsoft.com/v1.0/users/a/photo/$value", "t", { fetch: f }))).toEqual(new Uint8Array([1, 2, 3]));
    await expect(providerBytes("microsoft", "https://evil.example/x", "t", { fetch: f })).rejects.toThrow(/off-origin/);
    const missing = fakeFetch(json(404, { error: { code: "ImageNotFound" } }));
    await expect(providerBytes("microsoft", "https://graph.microsoft.com/v1.0/users/a/photo/$value", "t", { fetch: missing.f })).rejects.toMatchObject({ kind: "not_found" });
  });
});

describe("mapLimit", () => {
  it("never runs more than the limit at once and keeps order", async () => {
    let running = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5, 6], 2, async (n) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 2));
      running--;
      return n * 2;
    });
    expect(out).toEqual([2, 4, 6, 8, 10, 12]);
    expect(peak).toBeLessThanOrEqual(2);
  });
});

describe("scopes registry reproduces what the products ask today (no one has to reconnect)", () => {
  const G = "https://www.googleapis.com/auth";
  it("Arctic's Google calendar flow, with and without Meet and directory", () => {
    expect(googleScopesFor(["calendar"])).toEqual(["openid", "email", `${G}/calendar.events.readonly`]);
    expect(googleScopesFor(["calendar", "meet", "directory"])).toEqual([
      "openid",
      "email",
      `${G}/calendar.events.readonly`,
      `${G}/meetings.space.readonly`,
      `${G}/directory.readonly`,
      `${G}/contacts.readonly`,
    ]);
  });
  it("Fennec's Google connect flow", () => {
    expect(googleScopesFor(["gmail", "calendar", "directory"])).toEqual([
      "openid",
      "email",
      `${G}/gmail.readonly`,
      `${G}/calendar.events.readonly`,
      `${G}/directory.readonly`,
      `${G}/contacts.readonly`,
    ]);
  });
  it("Microsoft: Fennec's mail and calendar, Arctic's calendar", () => {
    expect(microsoftScopesFor(["mail", "calendar"])).toEqual(["openid", "email", "offline_access", "User.Read", "Mail.Read", "Calendars.Read"]);
    expect(microsoftScopesFor(["calendar"])).toEqual(["openid", "email", "offline_access", "User.Read", "Calendars.Read"]);
  });
  it("matches grants in each provider's own vocabulary: a Graph scope never satisfies a Google gate", () => {
    expect(grantedFeatures("google", ["openid", ...featureScopes("google", "directory")])).toEqual(["directory"]);
    expect(grantedFeatures("google", ["Calendars.Read", "Mail.Read"])).toEqual([]);
    expect(grantedFeatures("microsoft", ["calendars.read", "openid"])).toEqual(["calendar"]);
    expect(grantedFeatures("microsoft", featureScopes("google", "directory"))).toEqual([]);
  });
});

describe("provider config", () => {
  const redirect = "https://app.example/cb";
  it("Google needs both halves", () => {
    expect(googleConnectConfig({ GOOGLE_CLIENT_ID: "id" }, redirect)).toBeNull();
    expect(googleConnectConfig({ GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: " s " }, redirect)).toEqual({ clientId: "id", clientSecret: "s", redirectUri: redirect });
    expect(googleConnectConfig({ GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "s" }, redirect)).toBeNull();
  });
  it("Microsoft pins a lone tenant, spans organizations otherwise, and MICROSOFT_TENANT wins", () => {
    const base = { ENTRA_CLIENT_ID: "id", ENTRA_CLIENT_SECRET: "s" };
    expect(microsoftConnectConfig(base, redirect)?.tenantSegment).toBe("organizations");
    expect(microsoftConnectConfig({ ...base, ENTRA_ALLOWED_TENANTS: "AAA" }, redirect)?.tenantSegment).toBe("aaa");
    expect(microsoftConnectConfig({ ...base, ENTRA_ALLOWED_TENANTS: "aaa bbb" }, redirect)?.tenantSegment).toBe("organizations");
    expect(microsoftConnectConfig({ ...base, ENTRA_ALLOWED_TENANTS: "aaa", MICROSOFT_TENANT: "common" }, redirect)?.tenantSegment).toBe("common");
  });
  it("is set on the client pair alone, as Google is; no tenant list spans every work directory", () => {
    const base = { ENTRA_CLIENT_ID: "id", ENTRA_CLIENT_SECRET: "s" };
    expect(microsoftConnectConfig(base, redirect)).toMatchObject({ tenantSegment: "organizations", allowedTenants: [] });
    expect(microsoftConnectConfig({ ENTRA_CLIENT_ID: "id" }, redirect)).toBeNull();
  });
  it("reports what is missing, by canonical key", () => {
    const s = providerStatus({ GOOGLE_CLIENT_ID: "x" });
    expect(s.google).toEqual({ provider: "google", configured: false, missing: ["GOOGLE_CLIENT_SECRET"] });
    expect(s.microsoft.missing).toEqual(["ENTRA_CLIENT_ID", "ENTRA_CLIENT_SECRET"]);
  });
});

describe("Google clients", () => {
  it("walks the page-token chain and says when the cap truncated it", async () => {
    const { f, calls } = fakeFetch(
      json(200, { items: [{ id: "a" }], nextPageToken: "p2" }),
      json(200, { items: [{ id: "b" }], nextPageToken: "p3" }),
    );
    const out = await googleListEventsAll("t", { timeMin: "2026-01-01T00:00:00Z" }, { maxPages: 2 }, { fetch: f });
    expect(out.items.map((e) => e.id)).toEqual(["a", "b"]);
    expect(out.truncated).toBe(true);
    expect(calls[1]!.url).toContain("pageToken=p2");
    expect(calls[0]!.url).toContain("calendars/primary/events");
    expect(calls[0]!.url).toContain("singleEvents=true");
  });

  it("is not truncated when the chain ends inside the cap", async () => {
    const { f } = fakeFetch(json(200, { items: [{ id: "a" }] }));
    expect((await googleListEventsAll("t", {}, { maxPages: 4 }, { fetch: f })).truncated).toBe(false);
  });

  it("freeBusy posts the calendars it was asked about", async () => {
    const { f, calls } = fakeFetch(json(200, { calendars: { "host@x.com": { busy: [] } } }));
    await googleFreeBusy("t", { timeMin: "a", timeMax: "b", calendarIds: ["host@x.com"] }, { fetch: f });
    expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({ timeMin: "a", timeMax: "b", items: [{ id: "host@x.com" }] });
  });

  it("an event insert is never retried (a repeat would book twice)", async () => {
    const { f, calls } = fakeFetch(json(503, {}), json(200, { id: "e" }));
    await expect(googleInsertEvent("t", "host@x.com", { summary: "s" }, {}, { fetch: f, ...noWait })).rejects.toBeInstanceOf(ProviderApiError);
    expect(calls).toHaveLength(1);
  });
});

describe("Graph clients", () => {
  it("follows nextLink, refuses an off-origin one, and flags truncation", async () => {
    const next = "https://graph.microsoft.com/v1.0/me/calendarView?$skip=1";
    const { f } = fakeFetch(json(200, { value: [1], "@odata.nextLink": next }), json(200, { value: [2], "@odata.nextLink": next }));
    const out = await graphAll<number>("t", "https://graph.microsoft.com/v1.0/me/calendarView", undefined, { maxPages: 2 }, { fetch: f });
    expect(out).toEqual({ items: [1, 2], truncated: true });

    const evil = fakeFetch(json(200, { value: [1], "@odata.nextLink": "https://evil.example/x" }));
    await expect(graphAll("t", "https://graph.microsoft.com/v1.0/me/messages", undefined, {}, { fetch: evil.f })).rejects.toThrow(/off-origin/);
    expect(() => graphNextLink("not a url")).toThrow(/unparsable/);
  });

  it("graphMe prefers mail, falls back to the UPN, degrades on a refusal, but not on a dead token", async () => {
    expect(await graphMe("t", { fetch: fakeFetch(json(200, { mail: "A@X.com", userPrincipalName: "u#EXT#" })).f })).toBe("a@x.com");
    expect(await graphMe("t", { fetch: fakeFetch(json(200, { mail: null, userPrincipalName: "U@x.com" })).f })).toBe("u@x.com");
    expect(await graphMe("t", { fetch: fakeFetch(json(403, {})).f })).toBeNull();
    await expect(graphMe("t", { fetch: fakeFetch(json(401, { error: { code: "InvalidAuthenticationToken" } })).f })).rejects.toBeInstanceOf(ProviderApiError);
  });
});
