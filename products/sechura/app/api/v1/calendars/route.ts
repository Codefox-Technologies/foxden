import { route } from "@/lib/api/rest";
import { listCalendarsOp } from "@/lib/cfg/api";

export const dynamic = "force-dynamic";

/** GET /api/v1/calendars[?include_archived=true] → business calendars (timezone, working hours, holiday regions). Changes go through change sets (propose_changes). */
export const GET = route(listCalendarsOp, { input: ({ req }) => Object.fromEntries(new URL(req.url).searchParams) });
