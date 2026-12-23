import { z } from "zod/v4";
import type { Actor } from "@/lib/access/actor";
import { apiRead } from "@/lib/api/operations";
import { ApiError } from "@/lib/api/errors";
import { issuesText } from "@/lib/api/schemas";
import { tool, type WorkToolset } from "@/lib/mcp/define";
import { listAccessRules } from "./read";

/**
 * Rules are changed through propose_changes; who is in a bundle, and what it grants, is set by people in
 * the app only.
 */
export const ListAccessRulesInput = z.object({}).strict();

export async function listAccessRulesOp(actor: Actor, raw: unknown) {
  const r = ListAccessRulesInput.safeParse(raw ?? {});
  if (!r.success) throw new ApiError(422, "validation", issuesText(r.error));
  return apiRead((tx) => listAccessRules(tx, actor));
}

export const ACCESS_TOOLS: WorkToolset = [
  tool({
    name: "list_access_rules", title: "List access rules", scope: "read",
    description: "Record rules (which records of a board or type a role or bundle may read or change) and field rules " +
      "(fields hidden or read-only for a role or bundle), the role bundles, and which fields are read-only for you. " +
      "Managers see every rule and bundle member; others see the rules on what they can read. Change them with propose_changes.",
  }, ListAccessRulesInput, listAccessRulesOp),
];
