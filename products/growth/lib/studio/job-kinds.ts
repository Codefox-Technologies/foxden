/** A leaf file: it imports nothing, so the kinds' union never makes an import cycle. */
export const STUDIO_JOB_KINDS = ["studio.tick", "studio.routine_run", "studio.meeting_ended", "studio.subscribe"] as const;
export type StudioChainKind = "studio.tick";
