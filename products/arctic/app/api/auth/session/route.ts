import type { NextRequest } from "next/server";
import { sessionStateResponse } from "@codefox/shared/auth/session-state.ts";
import { handlers } from "@/auth";
import { getSessionCtx } from "@/lib/auth";
import { withAuthBasePath } from "@/lib/auth-request";

export const dynamic = "force-dynamic";

/**
 * Two readers share this address: Auth.js's `useSession()` needs the real answer (owner controls read
 * `user.id` from it), and the rail's `SessionWatch` wants a 401 naming the sign-in page. So a signed-in
 * browser gets Auth.js's own answer and a signed-out one the 401.
 */
export async function GET(req: NextRequest): Promise<Response> {
  if (!(await getSessionCtx())) return sessionStateResponse(false, "/signin");
  return handlers.GET(withAuthBasePath(req) as NextRequest);
}
