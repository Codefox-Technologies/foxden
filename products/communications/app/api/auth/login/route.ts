import { login } from "@/lib/auth/service";
import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { readJson } from "@/lib/http/body";
import { staffSessionCookie } from "@/lib/http/auth";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { loginInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const input = loginInputSchema.parse(await readJson(request));
    const session = await login(getDatabase(), input);
    return dataResponse({ user: session.user }, {
      headers: { "set-cookie": staffSessionCookie(session.token, session.expiresAt) },
    });
  });
}
