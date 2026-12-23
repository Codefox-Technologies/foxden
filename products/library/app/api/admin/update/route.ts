import { adminRoutes } from "@/lib/admin-routes";

/** Asked by Foxden Admin, signed with the feed secret; without the secret there is no route. */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = adminRoutes.update;
export const POST = adminRoutes.update;
