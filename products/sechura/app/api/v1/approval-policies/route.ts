import { route } from "@/lib/api/rest";
import { listApprovalPoliciesOp } from "@/lib/cfg/api";

export const dynamic = "force-dynamic";

/** GET /api/v1/approval-policies[?include_archived=true] → approval policies of record types the caller can see. Changes go through change sets (propose_changes). */
export const GET = route(listApprovalPoliciesOp, { input: ({ req }) => Object.fromEntries(new URL(req.url).searchParams) });
