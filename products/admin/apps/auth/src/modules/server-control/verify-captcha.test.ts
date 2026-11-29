import { describe, expect, it, vi } from "vitest";
import { checkCaptchaSet } from "./verify-captcha";

const answer = (codes: string[]) => vi.fn(async () => new Response(JSON.stringify({ success: false, "error-codes": codes }))) as unknown as typeof fetch;
const keys = { provider: "turnstile", siteKey: "site", secret: "secret" };

describe("checkCaptchaSet", () => {
  it("lets real keys through without a note", async () => {
    expect(await checkCaptchaSet(keys, { fetcher: answer(["invalid-input-response"]) })).toEqual({ refused: null, note: "" });
  });
  it("refuses a secret the provider does not know, and says nothing changed", async () => {
    const verdict = await checkCaptchaSet(keys, { fetcher: answer(["invalid-input-secret"]) });
    expect(verdict.refused).toContain("Cloudflare does not know that secret key");
    expect(verdict.refused).toContain("Nothing was changed");
  });
  it("sends hCaptcha the site key, and refuses keys from two different sites", async () => {
    const fetcher = answer(["sitekey-secret-mismatch"]);
    expect((await checkCaptchaSet({ ...keys, provider: "hcaptcha" }, { fetcher })).refused).toContain("different hCaptcha sites");
    const [url, init] = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, { body: URLSearchParams }];
    expect(url).toBe("https://api.hcaptcha.com/siteverify");
    expect(init.body.get("sitekey")).toBe("site");
  });
  it("saves unchecked, with a note, when the provider cannot be asked or says nothing useful", async () => {
    const offline = vi.fn(async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    expect(await checkCaptchaSet(keys, { fetcher: offline })).toMatchObject({ refused: null, note: expect.stringContaining("unchecked") });
    expect(await checkCaptchaSet(keys, { fetcher: answer([]) })).toMatchObject({ refused: null, note: expect.stringContaining("unchecked") });
  });
});
