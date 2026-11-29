import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";

/**
 * Each pipeline's milestone steps over MCP (PROC-08, DEAL-07; the configuration
 * plan): the steps a person marks on its opportunities, which the
 * Milestones box's "Edit list…" changes. The read is every key's (an agent needs
 * them to mark a step and to read the funnel); the write is an admin's,
 * registered only for an admin's key and refused by the binding too. Bound in
 * `runtime.ts`; faked in the tests.
 */
export interface MilestoneStepsLayer {
  listMilestoneSteps(input: { pipelineId?: string }): Promise<unknown>;
  setMilestoneStep(input: {
    pipelineId: string;
    key: string;
    add?: boolean;
    label?: string;
    after?: string | null;
    archived?: boolean;
    role?: "negotiation" | "won" | "lost" | null;
  }): Promise<unknown>;
}

const json = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });

export function registerMilestoneStepTools(server: McpServer, layer: MilestoneStepsLayer, isAdmin: boolean): void {
  server.registerTool(
    "list_milestone_steps",
    {
      title: "List each pipeline's milestone steps",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the milestone steps of each pipeline (or of one, with pipelineId): the steps a person marks on its " +
        "opportunities with mark_opportunity_milestone, as the opportunity page's Milestones box shows them, archived " +
        "ones last. Each step: key (what the milestone log holds; it never changes), label (this instance's word), " +
        "position (null once archived), active, and role: what fills it in, negotiation, won or lost (reaching it fills " +
        "the step in; filled in by negotiation or won, it stands on the main funnel just before that step), or null for " +
        "a route step beside the funnel. A document of a kind writes <kind>_sent and <kind>_signed where its pipeline " +
        "lists them. Every pipeline also has outreach_attempted, contacted, discovery_booked, discovery_sat, " +
        "opportunity, negotiation, won and lost, which no list holds.",
      inputSchema: {
        pipelineId: z.string().optional().describe("Pipeline id (pip_…), from list_pipelines; every pipeline when left out"),
      },
    },
    async (args) => json(await layer.listMilestoneSteps(args)),
  );

  if (!isAdmin) return;

  server.registerTool(
    "set_milestone_step",
    {
      title: "Change a pipeline's milestone step",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Change one milestone step of a pipeline (managers only), as Edit list… on an opportunity's Milestones box does, or " +
        "add one (add true; the key is made from what is sent, so \"Contract signed\" becomes contract_signed, and after " +
        "says where it lands): rename it (label), move it (after: the key it goes after, or null for first), archive it " +
        "(archived true: off the box, kept on every opportunity that reached it) or restore it (archived false), and set " +
        "what fills it in (role: negotiation, won or lost, or null for nothing). Its key never changes, so reports and " +
        "history keep meaning what they meant. A step every pipeline already has (won, lost and the rest) cannot be " +
        "added. Returns the pipeline's steps as list_milestone_steps shows them.",
      inputSchema: {
        pipelineId: z.string().min(1).describe("Pipeline id (pip_…), from list_pipelines"),
        key: z.string().min(1).max(40).describe("The step's key, from list_milestone_steps (or the new step's name, with add)"),
        add: z.boolean().optional().describe("Put a new step on the list"),
        label: z.string().min(1).max(60).optional().describe("This instance's word for it"),
        after: z.string().max(40).nullable().optional().describe("Move it just after this key; null moves it first"),
        archived: z.boolean().optional().describe("true archives it, false restores it"),
        role: z.enum(["negotiation", "won", "lost"]).nullable().optional().describe("What fills it in; null for nothing"),
      },
    },
    async (args) => json(await layer.setMilestoneStep(args)),
  );
}
