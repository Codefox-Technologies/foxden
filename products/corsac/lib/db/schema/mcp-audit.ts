/**
 * The six tables `@codefox/shared/mcp/audit-rail.ts` reads and writes. Corsac's chassis test compares its
 * migrated tables with this.
 */
export {
  mcpCallOut,
  mcpDirectiveCursor,
  mcpDisabledIdentities,
  mcpDisabledKeys,
  mcpDisabledTools,
  mcpToolCallLimits,
} from "@codefox/shared/db/chassis-schema.ts";
