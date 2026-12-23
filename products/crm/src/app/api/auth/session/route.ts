import { sessionStateResponse } from "@codefox/shared/auth/session-state.ts";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  return sessionStateResponse(Boolean(await getCurrentUser()));
}
