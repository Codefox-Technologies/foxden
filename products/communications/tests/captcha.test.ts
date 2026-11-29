import { describe, expect, it, vi } from "vitest";
import { captchaHostnames, captchaKeys, captchaSiteKey, verifyCaptcha } from "@/lib/http/captcha";
import { AppError } from "@/lib/errors";

const on = { COMMUNICATIONS_TURNSTILE_SITE_KEY: "site", COMMUNICATIONS_TURNSTILE_SECRET_KEY: "secret", BASE_URL: "https://chat.example.test" };
const good = { success: true, action: "visitor-session", hostname: "chat.example.test" };
const reply = (body: unknown) => vi.fn(async () => Response.json(body)) as unknown as typeof fetch;
async function refusal(work: Promise<void>) {
  const error = await work.then(() => null, (failure: unknown) => failure);
  expect(error).toBeInstanceOf(AppError);
  return { code: (error as AppError).code, status: (error as AppError).status };
}

describe("captcha keys", () => {
  it("is on only when both keys are set, and exposes only the site key", () => {
    expect(captchaKeys(on)).toEqual({ siteKey: "site", secret: "secret" });
    expect(captchaSiteKey(on)).toBe("site");
    expect(captchaKeys({ COMMUNICATIONS_TURNSTILE_SITE_KEY: "site" })).toBeNull();
    expect(captchaKeys({ COMMUNICATIONS_TURNSTILE_SECRET_KEY: "secret" })).toBeNull();
    expect(captchaSiteKey({ COMMUNICATIONS_TURNSTILE_SITE_KEY: " ", COMMUNICATIONS_TURNSTILE_SECRET_KEY: "secret" })).toBeNull();
  });
});

describe("verifyCaptcha", () => {
  it("does nothing, and calls nobody, when the check is off", async () => {
    const fetcher = reply({ success: false });
    await expect(verifyCaptcha(undefined, {}, fetcher)).resolves.toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("refuses a missing token without calling Cloudflare", async () => {
    const fetcher = reply({ success: true });
    expect(await refusal(verifyCaptcha(undefined, on, fetcher))).toEqual({ code: "captcha_required", status: 400 });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("sends the secret and token and accepts only an explicit success", async () => {
    const fetcher = reply(good);
    await expect(verifyCaptcha("token", on, fetcher)).resolves.toBeUndefined();
    const [url, init] = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({ secret: "secret", response: "token" });
    expect(await refusal(verifyCaptcha("token", on, reply({ ...good, success: false })))).toEqual({ code: "captcha_failed", status: 403 });
    expect(await refusal(verifyCaptcha("token", on, reply({ ...good, success: "true" })))).toEqual({ code: "captcha_failed", status: 403 });
  });
  it("refuses a passing token minted for another action or another host", async () => {
    expect(await refusal(verifyCaptcha("token", on, reply({ ...good, action: "login" })))).toEqual({ code: "captcha_failed", status: 403 });
    expect(await refusal(verifyCaptcha("token", on, reply({ ...good, hostname: "evil.example" })))).toEqual({ code: "captcha_failed", status: 403 });
    expect(await refusal(verifyCaptcha("token", on, reply({ success: true })))).toEqual({ code: "captcha_failed", status: 403 });
  });
  it("waives only the action for Cloudflare's test-key answers, never the host", async () => {
    const testKey = { success: true, hostname: "chat.example.test", metadata: { result_with_testing_key: true } };
    await expect(verifyCaptcha("token", on, reply(testKey))).resolves.toBeUndefined();
    expect(await refusal(verifyCaptcha("token", on, reply({ ...testKey, hostname: "example.com" })))).toEqual({ code: "captcha_failed", status: 403 });
  });
  it("takes hostnames from the explicit list, else from BASE_URL", () => {
    expect(captchaHostnames({ BASE_URL: "https://Chat.Example.test:8443/x" })).toEqual(["chat.example.test"]);
    expect(captchaHostnames({ BASE_URL: "https://a.test", COMMUNICATIONS_TURNSTILE_HOSTNAMES: "b.test, C.test" })).toEqual(["b.test", "c.test"]);
    expect(captchaHostnames({})).toEqual([]);
  });
  it("fails closed when Cloudflare cannot be reached or answers garbage", async () => {
    const down = vi.fn(async () => Promise.reject(new Error("offline"))) as unknown as typeof fetch;
    expect(await refusal(verifyCaptcha("token", on, down))).toEqual({ code: "captcha_unavailable", status: 503 });
    const garbage = vi.fn(async () => new Response("<html>")) as unknown as typeof fetch;
    expect(await refusal(verifyCaptcha("token", on, garbage))).toEqual({ code: "captcha_unavailable", status: 503 });
  });
});
