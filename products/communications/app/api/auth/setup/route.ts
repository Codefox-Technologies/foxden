import { setupTokenOk } from "@codefox/shared/auth/first-admin.ts";
import { requireSameOrigin } from "@/lib/auth/request";
import { createFirstManager, createSession } from "@/lib/auth/service";
import { codefoxAuthConfig } from "@/lib/config";
import { getDatabase } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { readJson } from "@/lib/http/body";
import { staffSessionCookie } from "@/lib/http/auth";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { firstManagerInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";

/**
 * The first manager of an install running alone (`createFirstManager`), opened only by the setup link's token
 * (`COMMUNICATIONS_SETUP_TOKEN`, the suite's `setupTokenOk`). With Admin connected the first manager arrives through
 * Admin instead (the first-owner rule), so this refuses.
 */
export async function POST(request: Request): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    if (codefoxAuthConfig()) throw new AppError("auth.setup_through_admin", 409, "This install signs in through Foxden Admin: sign in there to become its first manager.");
    const input = firstManagerInputSchema.parse(await readJson(request));
    if (!setupTokenOk(input.token, process.env.COMMUNICATIONS_SETUP_TOKEN, process.env.NODE_ENV)) {
      throw new AppError("auth.setup_link_invalid", 403, "This setup link is not valid. Use the link the installer printed.");
    }
    const db = getDatabase();
    const user = await createFirstManager(db, input);
    if (!user) throw new AppError("auth.setup_done", 409, "This install already has its first manager. Sign in instead.");
    const session = await createSession(db, user.id);
    return dataResponse({ user }, { headers: { "set-cookie": staffSessionCookie(session.token, session.expiresAt) } });
  });
}
