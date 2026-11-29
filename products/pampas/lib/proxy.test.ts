import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const service = vi.hoisted(() => {
  process.env.BASE_URL = "http://admin.example";
  process.env.FORMS_ORIGIN = "http://forms.example";
  return { headPolicyForKey: vi.fn(), captchaKeys: vi.fn() };
});

vi.mock("@/lib/anti-spam/captcha-keys", () => ({ captchaKeys: service.captchaKeys }));

vi.mock("@/lib/head-html/service", () => ({
  headPolicyForKey: service.headPolicyForKey,
  cspExtras: (hosts: string[]) => {
    const joined = hosts.length > 0 ? ` ${hosts.join(" ")}` : "";
    return { script: joined, connect: joined, img: joined };
  },
}));

import {
  HEAD_POLICY_CACHE_MAX_ENTRIES,
  headPolicyCache,
  hostedCsp,
  proxy,
} from "../proxy";

function request(url: string): NextRequest {
  return new NextRequest(url, { headers: { host: new URL(url).host } });
}

beforeEach(() => {
  service.headPolicyForKey.mockReset();
  service.captchaKeys.mockReset();
  service.captchaKeys.mockResolvedValue(null);
  headPolicyCache.clear();
  delete process.env.CAPTCHA_PROVIDER;
});

describe("hosted CSP", () => {
  it("pins the provider-less baseline character-for-character", () => {
    expect(hostedCsp("abc123", undefined)).toBe(
      "default-src 'self'; img-src 'self' data: blob:; font-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'; script-src 'self' 'nonce-abc123'",
    );
  });

  it("pins both captcha variants character-for-character", () => {
    expect(hostedCsp("abc123", "turnstile")).toBe(
      "default-src 'self'; img-src 'self' data: blob:; font-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'; script-src 'self' 'nonce-abc123' https://challenges.cloudflare.com; frame-src 'self' https://challenges.cloudflare.com",
    );
    expect(hostedCsp("abc123", "hcaptcha")).toBe(
      "default-src 'self'; img-src 'self' data: blob:; font-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://*.hcaptcha.com; frame-ancestors 'none'; form-action 'self'; base-uri 'none'; script-src 'self' 'nonce-abc123' https://js.hcaptcha.com https://*.hcaptcha.com; frame-src 'self' https://*.hcaptcha.com",
    );
  });

  it("pins configured hosts appended to script, connect and image directives", () => {
    const extras = {
      script: " https://cdn.example https://events.example",
      connect: " https://cdn.example https://events.example",
      img: " https://cdn.example https://events.example",
    };
    expect(hostedCsp("abc123", undefined, extras)).toBe(
      "default-src 'self'; img-src 'self' data: blob: https://cdn.example https://events.example; font-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://cdn.example https://events.example; frame-ancestors 'none'; form-action 'self'; base-uri 'none'; script-src 'self' 'nonce-abc123' https://cdn.example https://events.example",
    );
  });

  it("frames nowhere by default, and only where a form has named an origin", () => {
    // Every form today has an empty allow list, so this is the byte-identical
    // policy above — the hosted surface is not framed by default and adding a
    // per-form exception must not change that for anybody who has not asked.
    expect(hostedCsp("abc123", undefined, undefined, [])).toContain("frame-ancestors 'none'");

    // A form that HAS named origins permits exactly those. This is what lets the
    // Fennec partner portal render the referral form on its own page rather than
    // bouncing a signed-in partner to a second brand.
    expect(hostedCsp("abc123", undefined, undefined, ["https://crm.codefox.ai"])).toContain(
      "frame-ancestors https://crm.codefox.ai;",
    );
    expect(
      hostedCsp("abc123", undefined, undefined, ["https://crm.codefox.ai", "https://a.example"]),
    ).toContain("frame-ancestors https://crm.codefox.ai https://a.example;");
  });

  it("refuses an origin that could break out of the directive", () => {
    // `allowed_origins` is operator-entered. A value carrying a semicolon or a
    // quote would end the directive early and rewrite the rest of the policy, so
    // anything that is not a plain http(s) origin is dropped — and a list of
    // nothing but junk falls back to 'none' rather than to an empty directive,
    // which browsers read as "no restriction at all".
    expect(hostedCsp("abc123", undefined, undefined, ["https://ok.example; script-src *"])).toContain(
      "frame-ancestors 'none';",
    );
    expect(hostedCsp("abc123", undefined, undefined, ["'self' *"])).toContain("frame-ancestors 'none';");
    expect(hostedCsp("abc123", undefined, undefined, ["javascript:alert(1)"])).toContain(
      "frame-ancestors 'none';",
    );
  });
});

describe("proxy head policy plumbing", () => {
  it("bounds cached null policies while retaining recent lookups", async () => {
    service.headPolicyForKey.mockResolvedValue(null);

    for (let index = 0; index <= HEAD_POLICY_CACHE_MAX_ENTRIES; index += 1) {
      await proxy(request(`http://forms.example/f/cache-cap-${index}`));
    }

    expect(headPolicyCache.size).toBeLessThanOrEqual(HEAD_POLICY_CACHE_MAX_ENTRIES);
    expect(service.headPolicyForKey).toHaveBeenCalledTimes(
      HEAD_POLICY_CACHE_MAX_ENTRIES + 1,
    );

    await proxy(
      request(`http://forms.example/f/cache-cap-${HEAD_POLICY_CACHE_MAX_ENTRIES}`),
    );
    expect(service.headPolicyForKey).toHaveBeenCalledTimes(
      HEAD_POLICY_CACHE_MAX_ENTRIES + 1,
    );
  });

  it("queries only an exact /f/:key path, caches the result, and forwards the nonce on the request", async () => {
    service.headPolicyForKey.mockResolvedValue({
      hosts: ["https://cdn.example"],
      hasHeadHtml: true,
    });

    const first = await proxy(request("http://forms.example/f/cache-key"));
    const second = await proxy(request("http://forms.example/f/cache-key"));
    await proxy(request("http://forms.example/api/public/forms/cache-key"));
    await proxy(request("http://admin.example/forms"));

    expect(service.headPolicyForKey).toHaveBeenCalledTimes(1);
    expect(service.headPolicyForKey).toHaveBeenCalledWith("cache-key");
    expect(first.headers.get("content-security-policy")).toContain(
      "script-src 'self' 'nonce-",
    );
    expect(first.headers.get("content-security-policy")).toContain(" https://cdn.example");
    expect(second.headers.get("content-security-policy")).toContain(" https://cdn.example");
    const nonce = first.headers.get("x-middleware-request-x-pampas-nonce");
    expect(nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(first.headers.get("content-security-policy")).toContain(`'nonce-${nonce}'`);
  });

  it("admits the captcha provider saved in Settings when the server sets none", async () => {
    service.headPolicyForKey.mockResolvedValue(null);
    service.captchaKeys.mockResolvedValue({ provider: "turnstile", siteKey: "s", secret: "x", source: "pampas" });
    const res = await proxy(request("http://forms.example/f/captcha-key"));
    expect(res.headers.get("content-security-policy")).toContain("frame-src 'self' https://challenges.cloudflare.com");

    service.captchaKeys.mockRejectedValue(new Error("db unavailable"));
    const failed = await proxy(request("http://forms.example/f/captcha-key"));
    expect(failed.headers.get("content-security-policy")).not.toContain("cloudflare");
  });

  it("falls back to the base policy when the lookup fails or reports no usable HTML", async () => {
    service.headPolicyForKey.mockRejectedValueOnce(new Error("db unavailable"));
    const failed = await proxy(request("http://forms.example/f/failing-key"));
    expect(failed.headers.get("content-security-policy")).not.toContain("cdn.example");

    service.headPolicyForKey.mockResolvedValueOnce({
      hosts: ["https://cdn.example"],
      hasHeadHtml: false,
    });
    const empty = await proxy(request("http://forms.example/f/empty-key"));
    expect(empty.headers.get("content-security-policy")).not.toContain("cdn.example");
  });

  it("admits the published cover images' hosts as images only, with or without head HTML", async () => {
    service.headPolicyForKey.mockResolvedValueOnce({
      hosts: [],
      hasHeadHtml: false,
      embedOrigins: [],
      imageOrigins: ["https://images.example"],
    });
    const csp = (await proxy(request("http://forms.example/f/cover-key"))).headers.get("content-security-policy")!;
    expect(csp).toContain("img-src 'self' data: blob: https://images.example;");
    expect(csp.split("; ").find((part) => part.startsWith("script-src"))).not.toContain("images.example");
  });

  it("sets the robots refusal on both passed and redirected token surfaces", async () => {
    const passed = await proxy(request("http://forms.example/rights/token"));
    const redirected = await proxy(request("http://admin.example/r/token"));
    expect(passed.headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive");
    expect(redirected.headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive");
  });

  it("forwards the requested path to the page guard, overwriting any browser-sent value", async () => {
    const res = await proxy(
      new NextRequest("http://admin.example/forms/frm_1/build?tab=logic&_rsc=x", {
        headers: { host: "admin.example", "x-codefox-request-path": "//evil.example" },
      }),
    );
    expect(res.headers.get("x-middleware-request-x-codefox-request-path")).toBe("/forms/frm_1/build?tab=logic");
  });
});
