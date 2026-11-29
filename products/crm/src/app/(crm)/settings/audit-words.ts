import { humanizeOption } from "@/modules/leads/constants";

/**
 * An audit key as words a person reads ("lead.stage_changed" is "Lead stage
 * changed", "app_settings" is "App settings"). The key itself stays in the row's
 * title and in the filter's value, so a search or an MCP filter still uses it.
 */
export function auditWords(key: string): string {
  return humanizeOption(key.replace(/\./g, " "));
}
