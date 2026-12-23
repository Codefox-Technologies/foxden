import { AREAS } from "@/lib/areas";
import { AREA_GUIDES } from "./guide";
import { answer, READ, refuse, type Tool } from "./kit";

const getGrowthGuideTool: Tool = {
  def: {
    name: "get_growth_guide",
    title: "Get an area's guide",
    description:
      "One area's whole guide for an assistant: its call order, where its ids come from and the rules that always hold " +
      "for it. The instructions list each area in one line; read its guide here before you use that area's tools. An " +
      "area that is not built yet answers that it is coming. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: { area: { type: "string", enum: [...AREAS], description: `The area, as the instructions name it (${AREAS.join(", ")})` } },
      required: ["area"],
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const area = AREAS.find((a) => a === args.area);
    if (!area) return refuse(`area is one of ${AREAS.join(", ")}.`);
    const { guide } = AREA_GUIDES[area];
    return answer(guide ? { area, guide } : { area, guide: null, note: `The ${area} area is coming: it has no tools yet.` });
  },
};

export const growthGuideTools: readonly Tool[] = [getGrowthGuideTool];
