import { route } from "@/lib/api/rest";
import { listSlaPoliciesOp } from "@/lib/cfg/api";

export const dynamic = "force-dynamic";

/** Only policies the caller may see. Changes go through change sets (propose_changes). */
export const GET = route(listSlaPoliciesOp, { input: ({ req }) => Object.fromEntries(new URL(req.url).searchParams) });
