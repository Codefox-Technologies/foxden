import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CAPTCHA_TRIP_MS, captchaPublic, captchaRequired, formHasCaptcha, verifyCaptchaToken } from "./captcha";
import { checkCaptchaKeys, forgetStoredCaptchaKeys } from "./captcha-keys";

// env() is memoised against process.env; unit tests inject a mutable fake instead.
const fake = vi.hoisted(() => ({}) as Record<string, string | undefined>);
vi.mock("@/lib/config/env", () => ({ env: () => fake }));
// The settings row the keys saved in Pampas live on, and its sealed secret ("sealed:<plain>" here).
const row = vi.hoisted(() => ({ current: [] as { provider: string | null; siteKey: string | null; secretEnc: string | null }[], reads: 0 }));
vi.mock("@/lib/db/client", () => ({
  db: { select: () => ({ from: () => ({ where: () => ({ limit: async () => { row.reads += 1; return row.current; } }) }) }) },
}));
vi.mock("@/lib/crypto/secretbox", () => ({
  decryptSecret: (sealed: string) => { if (!sealed.startsWith("sealed:")) throw new Error("bad box"); return sealed.slice(7); },
}));

function configure(provider: "turnstile" | "hcaptcha" = "turnstile") {
  fake.CAPTCHA_PROVIDER = provider;
  fake.CAPTCHA_SITE_KEY = "site-key";
  fake.CAPTCHA_SECRET = "shh-secret";
}
const form = (over: { captcha?: "off" | "always" | "on_signal"; trippedAt?: Date | null } = {}) => ({
  settings: over.captcha ? { antiSpam: { captcha: over.captcha } } : {},
  captchaTrippedAt: over.trippedAt ?? null,
});
const ctx = (over: Partial<{ signalsFired: boolean; testMode: boolean; now: number }> = {}) => ({ signalsFired: false, testMode: false, ...over });

beforeEach(() => {
  for (const k of Object.keys(fake)) delete fake[k];
  row.current = [];
  row.reads = 0;
  forgetStoredCaptchaKeys();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("captchaPublic", () => {
  it("is null when unconfigured", async () => {
    expect(await captchaPublic()).toBeNull();
  });
  it("exposes provider + site key (never the secret) when configured", async () => {
    configure("hcaptcha");
    expect(await captchaPublic()).toEqual({ provider: "hcaptcha", siteKey: "site-key" });
  });
});

describe("captchaRequired", () => {
  it("is false when unconfigured, whatever the form says", async () => {
    expect(await captchaRequired(form({ captcha: "always" }), ctx({ signalsFired: true }))).toBe(false);
  });
  it("is false in test mode, even for always + signals + fresh trip (preview promise)", async () => {
    configure();
    expect(await captchaRequired(form({ captcha: "always", trippedAt: new Date() }), ctx({ signalsFired: true, testMode: true }))).toBe(false);
  });
  it("is false for mode off or absent, even with signals and a fresh trip", async () => {
    configure();
    expect(await captchaRequired(form({ captcha: "off", trippedAt: new Date() }), ctx({ signalsFired: true }))).toBe(false);
    expect(await captchaRequired(form({ trippedAt: new Date() }), ctx({ signalsFired: true }))).toBe(false);
  });
  it("is true for always, with or without signals", async () => {
    configure();
    expect(await captchaRequired(form({ captcha: "always" }), ctx())).toBe(true);
    expect(await captchaRequired(form({ captcha: "always" }), ctx({ signalsFired: true }))).toBe(true);
  });
  it("on_signal: follows the signals", async () => {
    configure();
    expect(await captchaRequired(form({ captcha: "on_signal" }), ctx())).toBe(false);
    expect(await captchaRequired(form({ captcha: "on_signal" }), ctx({ signalsFired: true }))).toBe(true);
  });
  it("on_signal: a fresh trip requires, a stale trip does not", async () => {
    configure();
    const now = Date.now();
    const fresh = new Date(now - CAPTCHA_TRIP_MS + 60_000);
    const stale = new Date(now - CAPTCHA_TRIP_MS - 60_000);
    expect(await captchaRequired(form({ captcha: "on_signal", trippedAt: fresh }), ctx({ now }))).toBe(true);
    expect(await captchaRequired(form({ captcha: "on_signal", trippedAt: stale }), ctx({ now }))).toBe(false);
  });
});

describe("verifyCaptchaToken", () => {
  it("is false on a missing token without calling the provider", async () => {
    configure();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await verifyCaptchaToken(undefined)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("posts secret + response form-encoded to the turnstile endpoint — and never the respondent's IP", async () => {
    configure("turnstile");
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ success: true }) }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await verifyCaptchaToken("tok-123")).toBe(true);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { body: URLSearchParams }];
    expect(url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    const body = new URLSearchParams(String(init.body));
    expect(body.get("secret")).toBe("shh-secret");
    expect(body.get("response")).toBe("tok-123");
    // privacy floor: token + secret ONLY — no remoteip (or any IP) field, ever
    expect([...body.keys()].sort()).toEqual(["response", "secret"]);
  });
  it("uses the hcaptcha endpoint for the hcaptcha provider", async () => {
    configure("hcaptcha");
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ success: true }) }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await verifyCaptchaToken("tok")).toBe(true);
    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toBe("https://api.hcaptcha.com/siteverify");
  });
  it("is false when the provider says success:false or non-JSON-true", async () => {
    configure();
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ success: false }) })));
    expect(await verifyCaptchaToken("tok")).toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ success: "true" }) })));
    expect(await verifyCaptchaToken("tok")).toBe(false);
  });
  it("is false on a non-2xx response or a network failure", async () => {
    configure();
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, json: async () => ({}) })));
    expect(await verifyCaptchaToken("tok")).toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("ECONNRESET"); }));
    expect(await verifyCaptchaToken("tok")).toBe(false);
  });
  it("gives the provider a deadline, so a hung siteverify cannot hang the submit", async () => {
    configure();
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ success: true }) }));
    vi.stubGlobal("fetch", fetchMock);
    await verifyCaptchaToken("tok");
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, { signal?: AbortSignal }];
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
  it("logs a server misconfiguration (a bad secret walls every respondent), even on Turnstile's HTTP 400", async () => {
    configure();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 400, json: async () => ({ success: false, "error-codes": ["invalid-input-secret"] }) })));
    expect(await verifyCaptchaToken("tok")).toBe(false);
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0][0])).toContain("invalid-input-secret");
    expect(String(warn.mock.calls[0][0])).not.toContain("shh-secret");
    warn.mockRestore();
  });
  it("stays quiet when the respondent's token is bad, spent or expired", async () => {
    configure();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ success: false, "error-codes": ["timeout-or-duplicate"] }) })));
    expect(await verifyCaptchaToken("tok")).toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ success: false, "error-codes": ["invalid-input-response"] }) })));
    expect(await verifyCaptchaToken("tok")).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("formHasCaptcha", () => {
  it("is false when no provider is configured, even for mode always (an inert wall is no wall)", async () => {
    expect(await formHasCaptcha({ antiSpam: { captcha: "always" } })).toBe(false);
  });
  it("is true for always and on_signal when a provider is configured", async () => {
    configure();
    expect(await formHasCaptcha({ antiSpam: { captcha: "always" } })).toBe(true);
    expect(await formHasCaptcha({ antiSpam: { captcha: "on_signal" } })).toBe(true);
  });
  it("is false for off and for UNSET mode (captchaRequired's unset-means-no-captcha default), provider configured", async () => {
    configure();
    expect(await formHasCaptcha({ antiSpam: { captcha: "off" } })).toBe(false);
    expect(await formHasCaptcha({})).toBe(false);
    expect(await formHasCaptcha(null)).toBe(false);
  });
});

describe("keys saved in Settings", () => {
  const save = (provider = "turnstile") => { row.current = [{ provider, siteKey: "own-site", secretEnc: "sealed:own-secret" }]; };

  it("are used when the server has none", async () => {
    save("hcaptcha");
    expect(await captchaPublic()).toEqual({ provider: "hcaptcha", siteKey: "own-site" });
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ success: true }) }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await verifyCaptchaToken("tok")).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { body: URLSearchParams }];
    expect(url).toBe("https://api.hcaptcha.com/siteverify");
    expect(new URLSearchParams(String(init.body)).get("secret")).toBe("own-secret");
  });
  it("lose to the server's keys, which are read without asking the database", async () => {
    save();
    configure("hcaptcha");
    expect(await captchaPublic()).toEqual({ provider: "hcaptcha", siteKey: "site-key" });
    expect(row.reads).toBe(0);
  });
  it("are answered from memory between reads, and read again once forgotten", async () => {
    save();
    await captchaPublic();
    await captchaPublic();
    expect(row.reads).toBe(1);
    row.current = [];
    forgetStoredCaptchaKeys();
    expect(await captchaPublic()).toBeNull();
  });
  it("count as none when this server cannot open the sealed secret", async () => {
    row.current = [{ provider: "turnstile", siteKey: "own-site", secretEnc: "sealed-elsewhere" }];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await captchaPublic()).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});

describe("checkCaptchaKeys", () => {
  const answer = (codes: string[]) => vi.fn(async () => ({ json: async () => ({ success: false, "error-codes": codes }) })) as unknown as typeof fetch;
  const keys = { provider: "turnstile" as const, siteKey: "site", secret: "secret" };

  it("is ok when the provider only refuses the made-up token", async () => {
    expect(await checkCaptchaKeys(keys, { fetcher: answer(["invalid-input-response"]) })).toEqual({ status: "ok" });
  });
  it("refuses a secret the provider does not know", async () => {
    expect(await checkCaptchaKeys(keys, { fetcher: answer(["invalid-input-secret"]) })).toEqual({ status: "secret_refused" });
  });
  it("says when hCaptcha's site key and secret belong to different accounts, and sends it the site key", async () => {
    const fetcher = answer(["sitekey-secret-mismatch"]);
    expect(await checkCaptchaKeys({ ...keys, provider: "hcaptcha" }, { fetcher })).toEqual({ status: "mismatch" });
    const [, init] = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, { body: URLSearchParams }];
    expect(new URLSearchParams(String(init.body)).get("sitekey")).toBe("site");
  });
  it("is unchecked, never refused, when the provider cannot be reached or says something else", async () => {
    expect(await checkCaptchaKeys(keys, { fetcher: vi.fn(async () => { throw new Error("offline"); }) as unknown as typeof fetch })).toEqual({ status: "unchecked" });
    expect(await checkCaptchaKeys(keys, { fetcher: answer([]) })).toEqual({ status: "unchecked" });
  });
});
