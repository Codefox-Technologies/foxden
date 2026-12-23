import { adminRoutes } from "@/lib/admin-routes";

/** A signed call is its only credential. */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// A response can carry files to fetch.
export const maxDuration = 120;

export const POST = adminRoutes.door;
