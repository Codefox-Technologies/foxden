import { asc, eq } from "drizzle-orm";
import { createApiKey } from "@/lib/api/keys";
import { writeAudit } from "@/lib/audit/write";
import { backstageOpen, env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

/**
 * Dev-only API-key mint (E2E_BACKSTAGE=1 with EMAIL_BACKEND=none) — the e2e backstage window for
 * driving /api/v1. Keys need a real creator (api_keys.created_by → users.id),
 * so the route attributes the key to the first (oldest) admin; before setup
 * has run there is no admin and the mint is a 409 — the e2e suite always
 * calls this after setup.
 */

export const dynamic = "force-dynamic";

/** Shut unless the e2e backstage is opted into (`backstageOpen`): a 404, so a real install shows no such route. */
function forbidden(): Response | null {
  return backstageOpen(env()) ? null : new Response(null, { status: 404 });
}

export async function POST(request: Request) {
  const denied = forbidden();
  if (denied) return denied;
  const body: unknown = await request.json().catch(() => ({}));
  const scope =
    typeof body === "object" && body !== null && (body as { scope?: unknown }).scope === "read"
      ? "read"
      : "readwrite"; // the widest §4 scope, so e2e can drive the whole surface
  const [admin] = await db
    .select()
    .from(users)
    .where(eq(users.role, "admin"))
    .orderBy(asc(users.createdAt))
    .limit(1);
  if (!admin) {
    return Response.json(
      { error: "No manager exists yet. Complete /setup before minting a key" },
      { status: 409 },
    );
  }
  const { key } = await db.transaction(async (tx) => {
    const minted = await createApiKey(tx, { label: "e2e backstage", createdBy: admin.id, scope });
    await writeAudit(tx, {
      actor: { type: "system" },
      action: "api_key.create",
      targetType: "apiKey",
      targetId: minted.id,
      meta: { label: "e2e backstage", scope },
    });
    return minted;
  });
  return Response.json({ key });
}
