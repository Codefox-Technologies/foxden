import { route } from "@/lib/api/rest";
import { listDashboardsOp } from "@/lib/api/dashboards";

export const dynamic = "force-dynamic";

export const GET = route(listDashboardsOp, { input: () => ({}) });
