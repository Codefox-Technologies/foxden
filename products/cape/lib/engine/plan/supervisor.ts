import { z } from "zod/v3";
import { DEFAULT_MAX_LEG_SECONDS, conferenceMember } from "@/lib/driver/conference";
import { conferenceMemberSchema } from "./inbound";

/**
 * Stage 5e (plan 04 Phase 4): a lead's browser leg, answered on the same parked-call agent-join fetch an agent's is,
 * with a join to the caller's `main-customer` room — always MUTED (`memberPolicy("supervisor")`): listen. Whisper and
 * barge are the executor's `member.set` participant updates once the join is confirmed (TeXML's `<Conference>` has no
 * coach attribute, plan 04 §3 [T4]). Like the agent's plan it carries no bearer and is not sealed or persisted.
 */
const schema = z.object({
  version: z.literal(1), kind: z.literal("supervisor"), interactionId: z.string(), mediaSessionId: z.string(), legId: z.string(),
  admissionId: z.string(), operationId: z.string(), commandId: z.string(), routingGeneration: z.number().int().positive(),
  supervisionId: z.string(), monitorSessionGeneration: z.number().int().positive(),
  dial: z.object({ timeLimit: z.number().int().positive().max(DEFAULT_MAX_LEG_SECONDS), conference: conferenceMemberSchema }).strict(),
}).strict().refine(p => p.dial.conference.muted && !p.dial.conference.startOnEnter && !p.dial.conference.endOnExit, "supervisor_join_must_listen");
export type SupervisorDocumentPlan = z.infer<typeof schema>;

export function buildSupervisorPlan(input: Omit<SupervisorDocumentPlan, "version" | "kind" | "dial"> & { baseUrl: string; region?: string | null;
  maxLegSeconds: number }): SupervisorDocumentPlan {
  const { baseUrl, region, maxLegSeconds, ...ids } = input;
  return schema.parse({ version: 1, kind: "supervisor", ...ids, dial: { timeLimit: maxLegSeconds,
    // ADM-5 / CL-3: the same first-participant terms as every other join path.
    conference: conferenceMember({ role: "supervisor", preAdmitted: true, label: ids.legId, baseUrl, region }) } });
}

export function parseSupervisorPlan(value: unknown): SupervisorDocumentPlan {
  return schema.parse(value);
}
