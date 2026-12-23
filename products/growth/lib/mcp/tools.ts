import { errorResult } from "@codefox/shared/mcp/tool-kit.ts";
import type { McpToolResult, McpToolset } from "@codefox/shared/mcp/server.ts";
import type { Area } from "@/lib/areas";
import { campaignTools } from "./campaigns";
import { contactTools } from "./contacts";
import { destinationTools } from "./destinations";
import { doNotMailTools } from "./do-not-mail";
import { feedbackTools } from "./feedback";
import { fennecTools } from "./fennec";
import { findTools } from "./find";
import { formTools } from "./forms";
import { growthGuideTools } from "./growth-guide";
import { importTools } from "./imports";
import { journeysTools } from "./journeys";
import type { Tool } from "./kit";
import { memberTools } from "./members";
import { outwardTools } from "./outward";
import { pagesTools } from "./pages";
import { segmentTools } from "./segments";
import { sendingTools } from "./sending";
import { settingsTools } from "./settings";
import { socialTools } from "./social";
import { studioTools } from "./studio";
import { listeningTools } from "./listening";
import { revenueTools } from "./revenue";
import { blogTools } from "./blog";
import { paidTools } from "./paid";
import { emailsTools } from "./emails";
import { deliveryTools } from "./delivery";
import { analyticsTools } from "./analytics";
import { scoringTools } from "./scoring";
import { outboundTools } from "./outbound";
import { complianceTools } from "./compliance";
import { reportsTools } from "./reports";
import { plansTools } from "./plans";
import { outgoingEventTools } from "./outgoing-events";
import { languagesTools } from "./languages";
import { templateTools } from "./templates";
import { topicTools } from "./topics";
import { resultsTools } from "./results";
import { trackingTools } from "./tracking";
import type { McpCtx } from "./suite-auth";
import { youTools } from "./you";

/**
 * Everything a screen does, a tool does: a step that adds a screen adds its tool in the area's module, with
 * `kit.ts`'s annotations, and maps its new pages, routes and actions in `mcp-parity.json` or the area's
 * `parity/<area>.json`.
 */
export const AREA_TOOLS: Readonly<Record<Area, readonly Tool[]>> = {
  journeys: journeysTools,
  pages: pagesTools,
  studio: studioTools,
  social: socialTools,
  feedback: feedbackTools,
  listening: listeningTools,
  revenue: revenueTools,
  blog: blogTools,
  paid: paidTools,
  emails: emailsTools,
  delivery: deliveryTools,
  analytics: analyticsTools,
  scoring: scoringTools,
  outbound: outboundTools,
  compliance: complianceTools,
  languages: languagesTools,
  reports: reportsTools,
  plans: plansTools,
};

export const growthToolset: McpToolset<McpCtx> = [
  ...youTools,
  ...growthGuideTools,
  ...memberTools,
  ...settingsTools,
  ...contactTools,
  ...segmentTools,
  ...topicTools,
  ...doNotMailTools,
  ...importTools,
  ...sendingTools,
  ...templateTools,
  ...campaignTools,
  ...trackingTools,
  ...resultsTools,
  ...formTools,
  ...fennecTools,
  ...outwardTools,
  ...destinationTools,
  ...outgoingEventTools,
  ...findTools,
  ...Object.values(AREA_TOOLS).flat(),
];

/** For tests: the HTTP route goes through `handleMcpMessage`, which adds the confirm gate and the rail. */
export async function callTool(ctx: McpCtx, name: string, args: Record<string, unknown> = {}): Promise<McpToolResult> {
  const tool = growthToolset.find((t) => t.def.name === name);
  if (!tool) return errorResult(`Unknown tool: ${name}`);
  return tool.handler(ctx, args);
}
