import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import { logError } from "@/lib/ops/log";
import { sendMail } from "@/lib/email/transport";
import { portalLinkMessage } from "@/lib/portal/auth/email";
import { recheckPortalHost } from "@/lib/portal/auth/hosts";
import { portalLinkUrl, requestPortalLink } from "@/lib/portal/auth/magic-link";
import { portalSameOrigin } from "@/lib/portal/auth/request";
import { badOrigin, notFoundResponse, portalRoute, safePortalPath, seeOther, tooMany, withNext } from "@/lib/portal/auth/routes";
import { clientIp, firmNameFor } from "@/lib/portal/auth/page";

export const dynamic = "force-dynamic";

/** Per address, 5 an hour in the database (lib/portal/auth/magic-link.ts); per IP, here. */
const IP_LIMIT = { max: 10, windowMs: 15 * 60 * 1000 };

/**
 * Always the same answer, whether or not the address holds a live identity, and it never waits for the mail,
 * whose timing would tell. The link is built from the resolved portal origin, never the Host header. A failed
 * send is logged, never shown.
 */
export async function POST(req: Request) {
  const ctx = await portalRoute(req);
  if (!ctx) return notFoundResponse();
  if (!portalSameOrigin(req.headers, ctx.origin)) return badOrigin();
  if (!rateLimit("sechura.portal.link", clientIp(req.headers) ?? "unknown", IP_LIMIT)) return tooMany();
  if (ctx.origin.hostId && !(await recheckPortalHost(ctx.origin.hostId))) return notFoundResponse();
  const form = await req.formData().catch(() => null);
  if (!form) return new Response("Invalid form", { status: 400 });
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const next = safePortalPath(form.get("next"));
  const link = email ? await requestPortalLink(email, ctx.origin) : null;
  if (link) {
    const firm = await firmNameFor(ctx.origin.workspaceId, ctx.settings);
    const url = portalLinkUrl(ctx.origin, link.token, next);
    void sendMail(portalLinkMessage({ to: email, url, kind: "sign_in", firm, words: ctx.settings.words }))
      // The code alone: a mail server's refusal quotes the address.
      .catch((e) => logError("[portal] a sign-in link could not be sent", (e as { code?: unknown } | null)?.code ?? "no code"));
  }
  return seeOther(ctx.origin, withNext("/portal/login?sent=1", next));
}
