import { cookies } from "next/headers";
import { sessionStateResponse } from "@codefox/shared/auth/session-state.ts";
import { sessionStaff, STAFF_COOKIE } from "@/lib/http/auth";

export const dynamic = "force-dynamic";

/** Is this browser still signed in here? The rail's `SessionWatch` asks when a tab comes back into view. */
export async function GET(): Promise<Response> {
  // A check that cannot answer (the database down) says nothing about the session: 503 leaves the page alone.
  try {
    return sessionStateResponse(Boolean(await sessionStaff((await cookies()).get(STAFF_COOKIE)?.value)));
  } catch {
    return new Response(null, { status: 503 });
  }
}
