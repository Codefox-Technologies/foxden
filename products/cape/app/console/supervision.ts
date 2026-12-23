/**
 * What the agent is told when a team lead monitors her call. Coach and join always tell her; a lead who only listens tells her
 * unless the client's policy is silent listening (the server then sends null).
 */
export type SupervisionNotice = { mode: "listen" | "whisper" | "barge"; byName: string; coachingMe: boolean };

export function supervisionWords(s: SupervisionNotice): string {
  if (s.mode === "barge") return `${s.byName} joined the call: the caller can hear them`;
  if (s.mode === "whisper" && s.coachingMe) return `${s.byName} is coaching you: only you can hear them`;
  return `${s.byName} is listening in`;
}
