import { json, requireRole } from "@/lib/admin/http";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { readProfileBounds } from "@/lib/outbound/provider-profile";
import { accountSetupApi, adoptResource, createResource, providerView, setupUnsupported } from "@/lib/provider";

export const dynamic = "force-dynamic";

/**
 * Stage 6 B4: Cape creates its own TeXML app or agents' connection (tagged `cape`),
 * reads it back, and saves it as the account's — the engine uses it after its
 * next restart. Only for an account saved here; access-logged.
 */
export async function POST(req: Request, ctx: { params: Promise<{ key: string }> }) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const e = env();
  const unsupported = setupUnsupported(e);
  if (unsupported) return unsupported;
  const { key } = await ctx.params;
  if (key !== "app" && key !== "connection") return json({ code: "not_found" }, 404);
  const account = await accountSetupApi(e);
  if ("refused" in account) return account.refused;
  if (account.source !== "db") return json({ code: "provider_env_managed" }, 409);
  let id: string;
  try { id = await createResource(account.api, { baseUrl: e.BASE_URL, orgName: e.ORG_NAME, appId: account.appId, connectionId: account.connectionId,
    bounds: await readProfileBounds(db) }, key); }
  catch (error) { return json({ code: "create_failed", detail: error instanceof Error ? error.message.slice(0, 400) : String(error) }, 502); }
  await adoptResource({ userId: user.id, req }, key, id);
  return json({ id, provider: await providerView(e) }, 201);
}
