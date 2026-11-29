import { requireSameOrigin } from "@/lib/auth/request";
import { consumePasswordReset } from "@/lib/auth/reset";
import { getDatabase } from "@/lib/db/client";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { passwordResetConfirmSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";

/** Choose a new password with an emailed link: once, within the hour, and every session ends (`lib/auth/reset.ts`). */
export async function POST(request: Request): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const { token, password } = passwordResetConfirmSchema.parse(await readJson(request));
    await consumePasswordReset(getDatabase(), token, password);
    return dataResponse({ reset: true });
  });
}
