import { requirePageUser } from "@/lib/auth/require";
import { firstSettingsPage } from "@/lib/settings/pages";

/** Settings opens on the first page this person has. */
export const dynamic = "force-dynamic";
export async function GET() {
  const user = await requirePageUser();
  return new Response(null, { status: 307, headers: { location: firstSettingsPage(user.role === "admin"), "cache-control": "no-store" } });
}
