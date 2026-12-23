import { adminRoutes } from "@/lib/admin-routes";

/**
 * Signed with the feed secret; without it there is no route. The update is still Fennec's own: the box
 * updater, asked with the secret only this app holds.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = adminRoutes.update;
export const POST = adminRoutes.update;
