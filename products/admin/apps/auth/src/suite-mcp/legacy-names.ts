/**
 * The gateway's names before the product owner renamed it, in one map: old name to
 * the tool or prompt it runs today. The contract rule (`@codefox/shared/mcp/contract.ts`) is never
 * to remove or rename a tool, so every `codefox_*` name an open session cached stays callable for
 * as long as such a client can connect: it is accepted here and routed to its `foxden_*` tool,
 * excluded from `tools/list` and `prompts/list`, and never advertised again.
 *
 * One explicit map, not scattered string checks: every site that guards on a gateway-owned name
 * (`startsWith("foxden_")`, a batch refusal, a schedule refusal, the body caps) reads its answer
 * from here, so the next rename is an edit to this file and the test beside it, not a grep.
 *
 * Dependency-free, like the names themselves (`gateway-tools.ts` and `workflows.ts` must be free
 * to import this if a guard needs the whole map, and tests pin it against them).
 */

/** The gateway's own tools today: the fifteen `foxden_*` definitions (`gateway-tools.ts`, `files.ts`). */
export const GATEWAY_TOOL_PREFIX = "foxden_";
/** What those tools were called earlier. Accepted forever, advertised never. */
export const LEGACY_GATEWAY_TOOL_PREFIX = "codefox_";

/**
 * Old gateway tool name, new. Exactly the fifteen advertised tools plus `codefox_read` /
 * `codefox_call`, which a compact connection lists; nothing else that starts with `codefox_`
 * ever existed, so anything else is simply unknown.
 */
export const LEGACY_GATEWAY_TOOL_NAMES: Readonly<Record<string, string>> = {
  codefox_status: "foxden_status",
  codefox_find_tools: "foxden_find_tools",
  codefox_search: "foxden_search",
  codefox_read: "foxden_read",
  codefox_call: "foxden_call",
  codefox_batch: "foxden_batch",
  codefox_upload_file: "foxden_upload_file",
  codefox_download_file: "foxden_download_file",
  codefox_read_file: "foxden_read_file",
  codefox_write_file: "foxden_write_file",
  codefox_list_files: "foxden_list_files",
  codefox_delete_file: "foxden_delete_file",
  codefox_schedule: "foxden_schedule",
  codefox_list_scheduled: "foxden_list_scheduled",
  codefox_cancel_scheduled: "foxden_cancel_scheduled",
};

/** Old workflow prompt name, new (`workflows.ts`). Same rule, same cheap alias. */
export const LEGACY_WORKFLOW_PROMPT_NAMES: Readonly<Record<string, string>> = {
  codefox_lead_to_signed_deal: "foxden_lead_to_signed_deal",
  codefox_meeting_follow_up: "foxden_meeting_follow_up",
  codefox_weekly_pipeline_review: "foxden_weekly_pipeline_review",
  codefox_customer_onboarding: "foxden_customer_onboarding",
  codefox_support_escalation: "foxden_support_escalation",
  codefox_form_responses_to_crm: "foxden_form_responses_to_crm",
  codefox_account_briefing: "foxden_account_briefing",
  codefox_call_follow_up: "foxden_call_follow_up",
  codefox_onboard_teammate: "foxden_onboard_teammate",
};

/** True for a name only the gateway owns, old or new spelling. */
export function isGatewayOwnedName(name: string): boolean {
  return name.startsWith(GATEWAY_TOOL_PREFIX) || name.startsWith(LEGACY_GATEWAY_TOOL_PREFIX);
}

/** True for an old-spelling name this module maps (never true for a `foxden_*` name). */
export function isLegacyGatewayName(name: string): boolean {
  return name in LEGACY_GATEWAY_TOOL_NAMES || name in LEGACY_WORKFLOW_PROMPT_NAMES;
}

/** The name a call runs as today: the `foxden_*` tool for a legacy alias, else the name unchanged. */
export function resolveLegacyGatewayName(name: string): string {
  return LEGACY_GATEWAY_TOOL_NAMES[name] ?? LEGACY_WORKFLOW_PROMPT_NAMES[name] ?? name;
}
