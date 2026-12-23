import { adminRoutes } from "@/lib/admin-routes";

/** A signed call is its only credential. */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const POST = adminRoutes.door;
