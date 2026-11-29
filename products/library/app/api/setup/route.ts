import { routeUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { exportSetup } from "@/lib/setup/read";

/**
 * GET /api/setup: Settings, Organisation's "Download this setup" (lib/setup/), the organisation's configuration as one
 * `library-setup` file. An admin's; anyone else is answered as if there were nothing here.
 */
export const runtime = "nodejs";

export async function GET(): Promise<Response> {
  const user = await routeUser();
  if (!user || user.role !== "admin") return Response.json({ error: "not-found" }, { status: 404 });
  const { setup } = await exportSetup(getDb(), viewerOf(user));
  return new Response(`${JSON.stringify(setup, null, 2)}\n`, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="library-setup-${setup.exportedAt!.slice(0, 10)}.json"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
