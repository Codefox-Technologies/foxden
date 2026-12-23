import { adminRoutes } from "@/lib/admin-routes";

export const dynamic = "force-dynamic";

/** The rail's app switcher reads this. With no answer from Admin every row stays. */
export const GET = adminRoutes.suiteLinks;
