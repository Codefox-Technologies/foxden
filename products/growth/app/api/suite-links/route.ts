import { adminRoutes } from "@/lib/admin-routes";

export const dynamic = "force-dynamic";

/** With no answer (signed out, Admin not connected or not yet read) every row stays. */
export const GET = adminRoutes.suiteLinks;
