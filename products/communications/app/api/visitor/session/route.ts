import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { resolveVisitorSession, startVisitorSession } from "@/lib/domain/visitor";
import { visitorSessionsPer5Minutes } from "@/lib/embed/config";
import { readJson } from "@/lib/http/body";
import { verifyCaptcha } from "@/lib/http/captcha";
import { embeddedRequest, visitorCookies, visitorToken } from "@/lib/http/auth";
import { consumeLimit } from "@/lib/http/limits";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { visitorSessionInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const { carrier = "cookie", captchaToken, ...input } = visitorSessionInputSchema.parse(await readJson(request));
    const db = getDatabase();
    const partitioned = embeddedRequest(request);
    const existingToken = visitorToken(request);
    const existing = existingToken ? await resolveVisitorSession(db, existingToken) : null;
    if (existing && existing.inboxSlug === input.inboxSlug) {
      return dataResponse({ sessionId: existing.sessionId, expiresAt: existing.expiresAt.toISOString(), reused: true, ...(carrier === "token" ? { token: existingToken } : {}) }, {
        headers: visitorCookies(existingToken!, existing.expiresAt, partitioned),
      });
    }
    // Checked before the budget: a bot that cannot pass never spends the instance's new-session allowance.
    await verifyCaptcha(captchaToken);
    await consumeLimit(db, "visitor-session:global", visitorSessionsPer5Minutes(), 5 * 60);
    const session = await startVisitorSession(db, input);
    return dataResponse({ sessionId: session.sessionId, expiresAt: session.expiresAt.toISOString(), reused: false, ...(carrier === "token" ? { token: session.token } : {}) }, {
      status: 201,
      headers: visitorCookies(session.token, session.expiresAt, partitioned),
    });
  });
}
