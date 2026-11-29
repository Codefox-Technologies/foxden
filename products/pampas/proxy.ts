import { NextResponse, type NextRequest } from "next/server";
import { routeDecision, shouldNoIndex } from "@/lib/proxy-rules";
import { cspExtras, headPolicyForKey } from "@/lib/head-html/service";
import { captchaKeys } from "@/lib/anti-spam/captcha-keys";
import { REQUEST_PATH_HEADER, requestPathOf } from "@codefox/shared/auth/return-path.ts";
import { securityHeaderMap } from "@codefox/shared/http/security-headers.mjs";
const base = new URL(process.env.BASE_URL ?? "http://localhost:3000");
const formsOrigin = new URL(process.env.FORMS_ORIGIN ?? base.toString());

type CspExtraParts = { script: string; connect: string; img: string };
type HeadPolicy = Awaited<ReturnType<typeof headPolicyForKey>>;

const EMPTY_CSP_EXTRAS: CspExtraParts = { script: "", connect: "", img: "" };
// Short, because a saved allowed origin must reach the CSP promptly (an embed refused for a minute after saving
// looks broken); one indexed read per form key per window is cheap.
const HEAD_POLICY_TTL_MS = 5_000;
export const HEAD_POLICY_CACHE_MAX_ENTRIES = 10_000;
export const headPolicyCache = new Map<
  string,
  { policy: HeadPolicy; expiresAt: number }
>();

function formKeyFromPath(pathname: string): string | null {
  const match = /^\/f\/([^/]+)\/?$/.exec(pathname);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

/**
 * The captcha provider whose widget the hosted page loads: the server's keys, else the ones saved in Settings
 * (`captchaKeys`, which answers from memory). Reading only CAPTCHA_PROVIDER left a provider saved in Settings
 * out of the CSP, so its widget was refused and every submission failed the captcha check.
 */
async function captchaProvider(): Promise<string | undefined> {
  if (process.env.CAPTCHA_PROVIDER) return process.env.CAPTCHA_PROVIDER;
  try {
    return (await captchaKeys())?.provider;
  } catch {
    return undefined;
  }
}

async function cachedHeadPolicy(key: string): Promise<HeadPolicy> {
  const now = Date.now();
  const cached = headPolicyCache.get(key);
  if (cached && cached.expiresAt > now) return cached.policy;
  try {
    const policy = await headPolicyForKey(key);
    if (!headPolicyCache.has(key) && headPolicyCache.size >= HEAD_POLICY_CACHE_MAX_ENTRIES) {
      headPolicyCache.clear();
    }
    headPolicyCache.set(key, { policy, expiresAt: now + HEAD_POLICY_TTL_MS });
    return policy;
  } catch {
    return null;
  }
}

/**
 * Which sites may frame this page.
 *
 * `'none'` for every form that has not named an origin, which is every form
 * today — the hosted surface is not framed by default and that does not change.
 * A form that HAS named origins (the same allow list the React embed uses; see
 * `headPolicyForKey`) permits exactly those, which is what lets the Fennec
 * partner portal render the referral form on its own page without bouncing a
 * signed-in partner to a second brand.
 */
function frameAncestors(embedOrigins: readonly string[] | undefined): string {
  const origins = (embedOrigins ?? []).filter((o) => /^https?:\/\/[^\s;']+$/.test(o));
  return origins.length > 0 ? origins.join(" ") : "'none'";
}

export function hostedCsp(
  nonce: string,
  provider: string | undefined,
  extras: CspExtraParts = EMPTY_CSP_EXTRAS,
  embedOrigins: readonly string[] = [],
): string {
  const scriptExtra = provider === "turnstile" ? " https://challenges.cloudflare.com"
    : provider === "hcaptcha" ? " https://js.hcaptcha.com https://*.hcaptcha.com" : "";
  const connectExtra = provider === "hcaptcha" ? " https://*.hcaptcha.com" : "";
  const frameSrc = provider === "turnstile" ? "; frame-src 'self' https://challenges.cloudflare.com"
    : provider === "hcaptcha" ? "; frame-src 'self' https://*.hcaptcha.com" : "";
  return `default-src 'self'; img-src 'self' data: blob:${extras.img}; font-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'${connectExtra}${extras.connect}; frame-ancestors ${frameAncestors(embedOrigins)}; form-action 'self'; base-uri 'none'; script-src 'self' 'nonce-${nonce}'${scriptExtra}${extras.script}${frameSrc}`;
}

export async function proxy(req: NextRequest) {
  const host = req.headers.get("host");
  const pathname = req.nextUrl.pathname;
  const decision = routeDecision(host, pathname, base.host, formsOrigin.host);
  if (decision.kind === "421") return new NextResponse(null, { status: 421 });
  if (decision.kind === "redirect") {
    const target = decision.to === "base" ? base : formsOrigin;
    const redirect = NextResponse.redirect(
      new URL(`${req.nextUrl.pathname}${req.nextUrl.search}`, target.origin),
      307,
    );
    if (shouldNoIndex(pathname)) {
      redirect.headers.set("x-robots-tag", "noindex, nofollow, noarchive");
    }
    return redirect;
  }
  const isRespondent = decision.surface === "respondent";

  // Hosted pages need their own nonce so Next's own inline RSC hydration bootstrap
  // scripts (framework-injected, not third-party) still run under `script-src 'self'`
  // with no `'unsafe-inline'`. Next only picks a nonce up from the CSP header on the
  // REQUEST (see next/dist/server/app-render/get-script-nonce-from-header.js), so the
  // header has to be forwarded via `request.headers`, not just set on the response.
  //
  // Every request also carries its own path to the page guard, which cannot
  // read its URL and needs it for `/login?next=`. `set`, so a value the browser
  // sent under that name never survives.
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set(REQUEST_PATH_HEADER, requestPathOf(req.nextUrl));
  let csp: string | undefined;
  if (isRespondent) {
    const nonce = crypto.randomUUID().replace(/-/g, "");
    // CSP for hosted pages (spec §6). Only /f/:key looks up owner-configured hosts;
    // captcha hosts remain conditional, and every other respondent route keeps the base
    // policy byte-identical when no CAPTCHA_PROVIDER is configured.
    const key = formKeyFromPath(pathname);
    const policy = key ? await cachedHeadPolicy(key) : null;
    const head = policy?.hasHeadHtml ? cspExtras(policy.hosts) : EMPTY_CSP_EXTRAS;
    // Cover images may sit on any host the builder accepted: images only, never scripts.
    const covers = (policy?.imageOrigins ?? []).filter((origin) => !head.img.includes(` ${origin}`));
    const extras = covers.length > 0 ? { ...head, img: `${head.img} ${covers.join(" ")}` } : head;
    csp = hostedCsp(nonce, await captchaProvider(), extras, policy?.embedOrigins ?? []);
    requestHeaders.set("content-security-policy", csp);
    requestHeaders.set("x-pampas-nonce", nonce);
  }

  const res = NextResponse.next({ request: { headers: requestHeaders } });
  // Hosted forms send their own framing policy (the nonce CSP below, whose frame-ancestors is the form's
  // embed allow list) and no referrer; every other surface is the suite's baseline, unframeable.
  const security = securityHeaderMap(
    isRespondent ? { framing: "leave", referrer: "no-referrer" } : { framing: "deny" },
  );
  for (const [name, value] of Object.entries(security)) res.headers.set(name, value);
  if (isRespondent) {
    res.headers.set("content-security-policy", csp!);
    if (shouldNoIndex(pathname)) {
      res.headers.set("x-robots-tag", "noindex, nofollow, noarchive");
    }
  }
  return res;
}
export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
