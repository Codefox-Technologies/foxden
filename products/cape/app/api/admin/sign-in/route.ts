import { json, requireRole } from "@/lib/admin/http";
import { readSignIn } from "@/lib/admin/sign-in";
import { env } from "@/lib/config/env";

export const dynamic = "force-dynamic";

/** Setup's "Sign-in" step: how people get into this instance (`lib/admin/sign-in.ts`). Admin only, read only. */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  return json(await readSignIn(env()));
}
