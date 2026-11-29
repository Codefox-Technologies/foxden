import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";

/**
 * The lead stages over MCP (the configuration plan, Decision 1): the
 * ordered list the Leads stage strip shows, each stage with its role. The read
 * is every key's (an agent needs the stages to filter and move leads); the
 * write is an admin's, like the stage menu on the strip, registered only for
 * an admin's key and refused by the binding too. Bound in `runtime.ts`; faked
 * in the tests.
 */
export interface LeadStagesLayer {
  listLeadStages(): Promise<unknown>;
  setLeadStage(input: { key: string; add?: boolean; label?: string; after?: string | null; archived?: boolean; moveTo?: string; pipeline?: true; converts?: boolean; onBoard?: boolean }): Promise<unknown>;
}

const json = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });

export function registerLeadStageTools(server: McpServer, layer: LeadStagesLayer, isAdmin: boolean): void {
  server.registerTool(
    "list_lead_stages",
    {
      title: "List the lead stages",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List this instance's lead stages in the order its Leads stage strip shows them, archived ones last: each " +
        "stage's key (what a lead's status holds and list_leads, advance_lead_status and the reports take; it never " +
        "changes), label (this instance's word for it), role (what the stage is for, which the rules read: start, " +
        "attempted, reached, meeting_booked, meeting_held, converted, parked or disqualified), position (null once " +
        "archived), active, pipeline (on the pipeline side of the outreach line), converts (a lead converts to an " +
        "opportunity from it) and onBoard (its leads are worked on the Opportunities board, not the Leads bucket), and locked: why it can't be archived, or null. Read the stages here rather than from a " +
        "tool's schema: an instance names them its own way.",
      inputSchema: {},
    },
    async () => json(await layer.listLeadStages()),
  );

  if (!isAdmin) return;

  server.registerTool(
    "set_lead_stage",
    {
      title: "Change a lead stage",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Change one lead stage (managers only), as its menu on the Leads stage strip does, or add one (add true; the key is " +
        "made from what is sent, so \"Site survey\" becomes site_survey, and after says where it lands): rename it (label), move it " +
        "(after: the key it goes after, or null for first), archive it (archived true: off the strip and the pickers; " +
        "the leads at it move first to moveTo, a working stage before the meeting ones, each move in the lead's history) " +
        "or restore it (archived false: back on the strip, empty). Its key and role never change, so reports and history " +
        "keep meaning what they meant: a lead that passed through an archived stage still counts as having reached it. " +
        "A stage a feature depends on is renamed and moved but never archived, and the refusal says why (list_lead_stages' " +
        "locked): the start, both meeting stages, converted and disqualified. With the attempted or reached stage archived, " +
        "outreach moves a lead to the other one; with the parked stage archived, nurture is no next step after a missed " +
        "meeting. A stage you add takes no role, so nothing automatic moves a lead into " +
        "it, and it sits on the side of the outreach line the stage before it is on. pipeline true is \"Pipeline starts here\": this stage, every stage " +
        "after it on the ladder and the converted stage count on the pipeline side of the outreach line (a call, email " +
        "or message counts on the side its person's lead stood on when it was made, history included), the rest on the " +
        "outreach side. converts is \"Can convert from here\": whether qualify_lead converts a lead at this stage " +
        "into an opportunity; only a working stage converts, and one always does. onBoard is \"Worked on the " +
        "Opportunities board\": its leads are the board's first columns and leave the Leads bucket; only a working stage. Returns the stages as " +
        "list_lead_stages shows them.",
      inputSchema: {
        key: z.string().min(1).max(40).describe("The stage's key, from list_lead_stages (or the new stage's name, with add)"),
        add: z.boolean().optional().describe("Put a new stage on the list"),
        label: z.string().min(1).max(40).optional().describe("This instance's word for it"),
        after: z.string().max(40).nullable().optional().describe("Move it just after this key; null moves it first"),
        archived: z.boolean().optional().describe("true archives it, false restores it"),
        moveTo: z.string().max(40).optional().describe("With archived true: the stage key its leads move to, when it holds any"),
        pipeline: z.literal(true).optional().describe("true: the pipeline starts at this stage"),
        converts: z.boolean().optional().describe("Whether a lead at this stage converts to an opportunity"),
        onBoard: z.boolean().optional().describe("Whether this stage's leads are worked on the Opportunities board"),
      },
    },
    async (args) => json(await layer.setLeadStage(args)),
  );
}
