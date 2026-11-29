/**
 * Stage 5e (plan 04 Phase 4, founder decision D3): what the agent is told when a team lead monitors her call — the
 * status read's `supervision` (`GET /api/agent/status`). Whisper and barge always tell her; a lead who only listens
 * tells her unless the client's policy is silent listening (the server then sends null). Said in the meters' slot as a
 * polite `role="note"`, never a second `role="status"` (the harness reads the first as the phase pill) nor an alert.
 */
export type SupervisionNotice = { mode: "listen" | "whisper" | "barge"; byName: string; coachingMe: boolean };

export function supervisionWords(s: SupervisionNotice): string {
  if (s.mode === "barge") return `${s.byName} joined the call`;
  if (s.mode === "whisper" && s.coachingMe) return `${s.byName} is coaching you; the caller can’t hear ${s.byName}`;
  return `${s.byName} is listening to this call`;
}
