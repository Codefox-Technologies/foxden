import { z } from "zod/v3";
import { DEFAULT_MAX_LEG_SECONDS, conferenceMember } from "@/lib/driver/conference";
import { conferenceMemberSchema } from "./inbound";

/**
 * The agent leg's committed document (`05` v3 OR-2): a browser-initiated call
 * to our TwiML App, answered with a join to the interaction's `main-customer`
 * conference.
 *
 * Unlike the inbound plan it carries no bearer: there is no Dial action, so
 * when the conference ends or the agent is removed the call simply ends. It is
 * therefore not sealed; the committed values are returned to the relay and
 * rendered without consulting any configuration (OB-8). It is not persisted
 * either, so its move to a neutral conference member (driver slice 0,
 * `version: 2`) needs no reader for the old shape.
 */
const schema = z.object({
  version: z.literal(2), interactionId: z.string(), mediaSessionId: z.string(), legId: z.string(),
  admissionId: z.string(), operationId: z.string(), commandId: z.string(), routingGeneration: z.number().int().positive(),
  agentSessionGeneration: z.number().int().positive(),
  // Plan 03 P1: whose room it is — the caller's (`main-customer`), or the agent's own outbound room (CL-2: she starts it).
  purpose: z.enum(["main-customer", "outbound-prejoin"]),
  dial: z.object({ timeLimit: z.number().int().positive().max(DEFAULT_MAX_LEG_SECONDS), conference: conferenceMemberSchema }).strict(),
}).strict();
export type AgentDocumentPlan = z.infer<typeof schema>;

export function buildAgentPlan(input: Omit<AgentDocumentPlan, "version" | "dial" | "purpose"> & { baseUrl: string; region?: string | null; maxLegSeconds: number;
  purpose?: AgentDocumentPlan["purpose"] }): AgentDocumentPlan {
  const { baseUrl, region, maxLegSeconds, purpose = "main-customer", ...ids } = input;
  // OB-8: the engine renders it with the instance driver inside the same decision.
  return schema.parse({ version: 2, ...ids, purpose, dial: { timeLimit: maxLegSeconds,
    // ADM-5: the same first-participant terms as the customer's join. The
    // customer normally arrives first and sets them, but a path that omits
    // them would make the conference's callbacks depend on a race.
    // Pre-admitted: the admission row is written in the same decision that
    // commits this document, before the document is handed over (ADM-2).
    conference: conferenceMember({ role: "agent", preAdmitted: true, purpose, label: ids.legId, baseUrl, region }) } });
}

export function parseAgentPlan(value: unknown): AgentDocumentPlan {
  return schema.parse(value);
}
