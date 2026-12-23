import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { env } from "@/lib/config/env";
import { isPageDomainOrigin } from "@/lib/pages/domains";
import { siteShowsGuide } from "@/lib/sites/doors";
import type { SiteRow } from "@/lib/sites/sites";
import { GUIDE_REQUEST_LIMITS } from "./words";

/** Keyed by the guide's id. A request from one address counts towards the same 30 a minute a sign-up does. */
export { burstOver, CAPTCHA_FIELD, captchaOn, captchaPublic, FORM_GUARDS as GUIDE_GUARDS, submitAllowed, verifyCaptcha } from "@/lib/forms/guards";
export { honeypotName, readStartStamp, startStamp } from "@/lib/forms/tokens";

export type GuideDoor = { kind: "own" } | { kind: "domain" } | { kind: "site"; site: SiteRow };

/**
 * With no Origin, only a same-origin request passes. Only the site's door may say the request came from the script or
 * its pop-up.
 */
export async function guideOriginAllowed(req: Request, guideId: string): Promise<GuideDoor | null> {
  const origin = req.headers.get("origin");
  if (!origin) return req.headers.get("sec-fetch-site") === "same-origin" ? { kind: "own" } : null;
  if (origin === new URL(env().BASE_URL).origin) return { kind: "own" };
  if (await isPageDomainOrigin(origin)) return { kind: "domain" };
  const site = await siteShowsGuide(origin, guideId);
  return site ? { kind: "site", site } : null;
}

export const downloadPageAllowed = (ip: string): boolean => rateLimitInfo("growth-guide-view", ip, { max: GUIDE_REQUEST_LIMITS.viewsPerMinute, windowMs: 60_000 }).ok;

export const downloadAllowed = (ip: string): boolean => rateLimitInfo("growth-guide-download", ip, { max: GUIDE_REQUEST_LIMITS.downloadsPerMinute, windowMs: 60_000 }).ok;
