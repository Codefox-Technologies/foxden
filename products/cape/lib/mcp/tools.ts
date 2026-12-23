import { aiTools } from "./ai";
import { callTools } from "./calls";
import { consoleTools } from "./console";
import { contactTools } from "./contacts";
import type { CapeTool } from "./define";
import { fennecTools } from "./fennec";
import { meTools } from "./me";
import { outboundTools } from "./outbound";
import { peopleTools } from "./people";
import { providerTools } from "./provider";
import { reportTools } from "./reports";
import { setupTools } from "./setup";
import { teamTools } from "./team";
import { worklistTools } from "./worklist";

/** Every Cape MCP tool, by area, in the order `tools/list` gives them. One file per area; each tool is one route. */
export const capeTools: CapeTool[] = [
  ...meTools, ...callTools, ...worklistTools, ...consoleTools, ...teamTools, ...reportTools,
  ...outboundTools, ...setupTools, ...peopleTools, ...aiTools, ...fennecTools, ...providerTools,
  ...contactTools,
];
