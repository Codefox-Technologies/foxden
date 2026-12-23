/** A leaf file: it imports nothing, so the kinds' union never makes an import cycle. */
export const JOURNEYS_JOB_KINDS = ["journeys.tick", "journey.scan", "journeys.advance", "journey.check", "journeys.fennec_tasks"] as const;
export type JourneysChainKind = "journeys.tick";
