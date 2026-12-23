import { directDoorRoute } from "@codefox/shared/auth/direct-doors.ts";
import { directDoors } from "@/lib/auth/direct";

export const dynamic = "force-dynamic";

/** `/api/auth/{google,microsoft}/{start,callback}`: the direct doors (`lib/auth/direct.ts`), dark while Admin signs people in. */
export function GET(req: Request, ctx: { params: Promise<{ provider: string; step: string }> }) {
  return directDoorRoute(directDoors, req, ctx);
}
