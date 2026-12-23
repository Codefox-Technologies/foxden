import { adminRoutes } from "@/lib/admin-routes";

/**
 * Signed with the feed secret; without it there is no route. Arctic's own automatic-updates switch is reported
 * (`ownAuto`) and not changed from here.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = adminRoutes.update;
export const POST = adminRoutes.update;
