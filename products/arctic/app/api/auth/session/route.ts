import type { NextRequest } from "next/server";
import { sessionStateResponse } from "@codefox/shared/auth/session-state.ts";
import { handlers } from "@/auth";
import { getSessionCtx } from "@/lib/auth";
import { withAuthBasePath } from "@/lib/auth-request";

export const dynamic = "force-dynamic";

/**
 * Two readers share this address, and Arctic is the one product where they collide. Auth.js owns it:
 * `useSession()` reads who is signed in from it, and the meeting page's owner controls (Archive, Delete, a re-run
 * of Enhance) need that answer's `user.id`. The rail's `SessionWatch` asks it when a tab comes back into view and
 * wants a 401 naming the sign-in page. So a signed-in browser gets Auth.js's own answer, and a signed-out one gets
 * `sessionStateResponse`'s 401, which `useSession()` reads as signed out.
 *
 * Answering `{ signedIn: true }` to everyone took `user` away from `useSession()` and hid every owner control.
 */
export async function GET(req: NextRequest): Promise<Response> {
  if (!(await getSessionCtx())) return sessionStateResponse(false, "/signin");
  return handlers.GET(withAuthBasePath(req) as NextRequest);
}
