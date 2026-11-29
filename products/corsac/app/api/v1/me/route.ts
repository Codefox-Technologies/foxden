import { eq } from "drizzle-orm";
import { requireApiKey } from "@/lib/api/auth";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import type { z } from "zod/v3";
import type { meResponseSchema } from "./schemas";

/**
 * GET /api/v1/me: whose key this is. The key's creator, the principal every
 * other call acts as. A read-scope key may call it, like any GET, and a key
 * whose creator is switched off gets `requireApiKey`'s 401 instead.
 */
export async function GET(req: Request): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const [me] = await db
    .select({ id: users.id, name: users.name, email: users.email, kind: users.kind, role: users.role })
    .from(users)
    .where(eq(users.id, key.createdBy))
    .limit(1);
  const body: z.infer<typeof meResponseSchema> = me!;
  return Response.json(body);
}
