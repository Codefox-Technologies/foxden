import { adminRoutes } from "@/lib/admin-routes";

/** A signed call is this door's only credential. */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const POST = adminRoutes.door;
