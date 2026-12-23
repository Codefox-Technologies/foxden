import { route } from "@/lib/api/rest";
import { listRecurrenceRulesOp } from "@/lib/cfg/api";

export const dynamic = "force-dynamic";

/** Only rules on boards the caller can read. Changes go through change sets (propose_changes). */
export const GET = route(listRecurrenceRulesOp, { input: ({ req }) => Object.fromEntries(new URL(req.url).searchParams) });
