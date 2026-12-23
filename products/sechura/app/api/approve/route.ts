import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import { clientIp, isSameOrigin } from "@/lib/auth/cookies";
import { env } from "@/lib/config/env";
import { APPROVE_LINK_LIMITS, useApprovalLink } from "@/lib/core/approvals/links";
import { isDomainError } from "@/lib/core/errors";
import { withCommandTx } from "@/lib/db/tx";

export const dynamic = "force-dynamic";

/**
 * A POST from the confirm page, never the emailed GET: link scanners open links, and a GET that voted would
 * vote for them. Same-origin only, rate-limited per address. The token travels in the form body, and every
 * answer is a redirect to a page that names no approval.
 */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  const done = (r: string) => Response.redirect(new URL(`/approve/done?r=${r}`, env().BASE_URL), 303);
  if (!rateLimit("sechura.approve.use", clientIp(req.headers) ?? "unknown", APPROVE_LINK_LIMITS.perIp)) return done("limited");
  const form = await req.formData().catch(() => null);
  if (!form) return new Response("Invalid form", { status: 400 });
  const token = String(form.get("token") ?? "");
  const comment = String(form.get("comment") ?? "").slice(0, 4000);
  try {
    const r = await withCommandTx((tx) => useApprovalLink(tx, token, comment || undefined));
    return done(r.status === "stale" ? "changed" : "recorded");
  } catch (e) {
    if (!isDomainError(e)) throw e;
    return done(e.code === "not_found" ? "expired" : "refused");
  }
}
