import { asc } from "drizzle-orm";
import { createApiKey } from "@/lib/api/keys";
import { backstageOpen, env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

/**
 * Dev-only API-key mint (E2E_BACKSTAGE=1 with EMAIL_BACKEND=none) — the e2e backstage window
 * for driving /api/v1, same guard as /api/dev/mailbox. Keys need a real
 * creator (api_keys.created_by → users.id), so the route attributes the
 * key to the first (oldest) user; before setup has run there is no user
 * and the mint is a 409 — the e2e suite always calls this after setup.
 */

export const dynamic = "force-dynamic";

/** Shut unless the e2e backstage is opted into (`backstageOpen`): a 404, so a real install shows no such route. */
function forbidden(): Response | null {
  return backstageOpen(env()) ? null : new Response(null, { status: 404 });
}

export async function POST() {
  const denied = forbidden();
  if (denied) return denied;
  const [user] = await db.select().from(users).orderBy(asc(users.createdAt)).limit(1);
  if (!user) {
    return Response.json(
      { error: "No user exists yet: complete /setup before minting a key" },
      { status: 409 },
    );
  }
  const { key } = await createApiKey(db, { label: "e2e backstage", createdBy: user.id });
  return Response.json({ key });
}
