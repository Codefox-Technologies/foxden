import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { getDb } from "@/lib/db/client";
import { addCampaignName, archiveCampaignName, listCampaignNames, type CampaignNameRow } from "@/lib/revenue/campaign-names";
import { ADD, answer, CHANGE, READ, refuse, type Tool } from "./kit";

const nameOut = (n: CampaignNameRow) => ({ campaign_name_id: n.id, slug: n.slug, label: n.label, archived: n.archivedAt !== null });
const listCampaignNamesTool: Tool = {
  def: {
    name: "list_campaign_names",
    title: "List campaign names",
    description: "The one list of campaign names (each slug is the utm_campaign tag) and their labels; archived: true lists archived ones too. Changes nothing.",
    inputSchema: { type: "object", properties: { archived: { type: "boolean", description: "Also list archived names" } } },
    annotations: READ,
  },
  handler: async (_ctx, args) => answer({ names: (await listCampaignNames(getDb(), { archived: args.archived === true })).map(nameOut) }),
};

const addCampaignNameTool: Tool = {
  def: {
    name: "add_campaign_name",
    title: "Add a campaign name",
    description: "Add a campaign name to the list, for a manager: its label and its slug (made from the label when left out), the tag links will carry. Returns it.",
    inputSchema: { type: "object", properties: { label: { type: "string", maxLength: 80, description: "As people read it" }, slug: { type: "string", maxLength: 60, description: "Optional: the tag itself" } }, required: ["label"] },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await addCampaignName(getDb(), ctx.user, { label: args.label, slug: args.slug });
    if (isRefused(done)) return refuse(done.error);
    return answer(nameOut(done));
  },
};

const archiveCampaignNameTool: Tool = {
  def: {
    name: "archive_campaign_name",
    title: "Archive a campaign name",
    description: "Take a campaign name off the list, for a manager; links that carry its tag keep it. Returns it.",
    inputSchema: { type: "object", properties: { campaign_name_id: { type: "string", description: "A campaign_name_id from list_campaign_names" } }, required: ["campaign_name_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await archiveCampaignName(getDb(), ctx.user, strArg(args.campaign_name_id));
    if (isRefused(done)) return refuse(done.error);
    return answer(nameOut(done));
  },
};

export const revenueTagTools: readonly Tool[] = [listCampaignNamesTool, addCampaignNameTool, archiveCampaignNameTool];
