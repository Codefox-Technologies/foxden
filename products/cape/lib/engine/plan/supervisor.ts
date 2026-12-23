import { z } from "zod/v3";
import { DEFAULT_MAX_LEG_SECONDS, conferenceMember } from "@/lib/driver/conference";
import { conferenceMemberSchema } from "./inbound";

/**
 * A lead's browser leg joins the caller's room always MUTED: listen. Whisper and barge are participant updates once
 * the join is confirmed, as TeXML's `<Conference>` has no coach attribute. It carries no bearer, and is not sealed or
 * persisted.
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
    conference: conferenceMember({ role: "supervisor", preAdmitted: true, label: ids.legId, baseUrl, region }) } });
}

export function parseSupervisorPlan(value: unknown): SupervisorDocumentPlan {
  return schema.parse(value);
}
