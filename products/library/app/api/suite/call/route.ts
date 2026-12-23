import { adminRoutes } from "@/lib/admin-routes";

/** Library's one door to the other apps (`@codefox/shared/suite/door.ts`): a signed call is its only credential. */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const POST = adminRoutes.door;
