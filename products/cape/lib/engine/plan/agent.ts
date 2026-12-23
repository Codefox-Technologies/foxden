import { z } from "zod/v3";
import { DEFAULT_MAX_LEG_SECONDS, conferenceMember } from "@/lib/driver/conference";
import { conferenceMemberSchema } from "./inbound";

/**
 * The agent leg's committed document: a join to the interaction's `main-customer` conference. It carries no bearer
 * (no Dial action), so it is not sealed. Rendered without consulting any configuration, and not persisted.
 */
const schema = z.object({
  version: z.literal(2), interactionId: z.string(), mediaSessionId: z.string(), legId: z.string(),
  admissionId: z.string(), operationId: z.string(), commandId: z.string(), routingGeneration: z.number().int().positive(),
  agentSessionGeneration: z.number().int().positive(),
  purpose: z.enum(["main-customer", "outbound-prejoin"]),
  dial: z.object({ timeLimit: z.number().int().positive().max(DEFAULT_MAX_LEG_SECONDS), conference: conferenceMemberSchema }).strict(),
}).strict();
export type AgentDocumentPlan = z.infer<typeof schema>;

export function buildAgentPlan(input: Omit<AgentDocumentPlan, "version" | "dial" | "purpose"> & { baseUrl: string; region?: string | null; maxLegSeconds: number;
  purpose?: AgentDocumentPlan["purpose"] }): AgentDocumentPlan {
  const { baseUrl, region, maxLegSeconds, purpose = "main-customer", ...ids } = input;
  return schema.parse({ version: 2, ...ids, purpose, dial: { timeLimit: maxLegSeconds,
    // The same first-participant terms as the customer's join: a path that omits them would make the conference's
    // callbacks depend on a race. Pre-admitted: the admission row is written in the same decision, before the document is
    // handed over.
    conference: conferenceMember({ role: "agent", preAdmitted: true, purpose, label: ids.legId, baseUrl, region }) } });
}

export function parseAgentPlan(value: unknown): AgentDocumentPlan {
  return schema.parse(value);
}
