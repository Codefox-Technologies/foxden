import { sessionStateResponse } from "@codefox/shared/auth/session-state.ts";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Is this browser still signed in here? The rail's `SessionWatch` asks when a tab comes back into view. */
export async function GET(): Promise<Response> {
  return sessionStateResponse(Boolean(await getCurrentUser()));
}
