import { adminRoutes } from "@/lib/admin-routes";

/** Foxden Admin's Updates page asks here, signed with the feed secret; without it there is no route. */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = adminRoutes.update;
export const POST = adminRoutes.update;
