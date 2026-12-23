/** No secret here: a page reads it in the browser. */
export type CaptchaProvider = "turnstile" | "hcaptcha";

export interface PublicCaptcha {
  provider: CaptchaProvider;
  siteKey: string;
  script: string;
}

export const CAPTCHA_FIELD: Record<CaptchaProvider, string> = { turnstile: "cf-turnstile-response", hcaptcha: "h-captcha-response" };

export const CAPTCHA_SCRIPT: Record<CaptchaProvider, string> = {
  turnstile: "https://challenges.cloudflare.com/turnstile/v0/api.js",
  hcaptcha: "https://js.hcaptcha.com/1/api.js",
};
