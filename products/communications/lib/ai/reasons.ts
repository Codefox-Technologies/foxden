import type { AiBlock } from "./types";

// Said wherever AI is off because Codefox Admin is not connected: Culpeo's AI runs only through Admin's gateway.
export const AI_OFF_WORDS = "AI runs through Foxden Admin. Connect Culpeo to Admin to turn it on.";

// Why Draft and Auto cannot be switched on (or are on and do nothing), in AI settings, the inbox header and the policy
// write's refusal. The fix is in Codefox Admin each time; the UI links Admin → AI when it knows where Admin is.
export const AI_BLOCKED_WORDS: Record<AiBlock, string> = {
  ai_unavailable: AI_OFF_WORDS,
  admin_ai_off: "Foxden Admin has switched AI off for Culpeo. An Admin owner can switch it back on in Admin → AI.",
  admin_no_model: "Foxden Admin has no model it can use for Culpeo yet. An Admin owner can choose one and add its vendor key in Admin → AI.",
  admin_refused: "Foxden Admin did not accept Culpeo's connection. Whoever runs this installation can reconnect Culpeo to Admin.",
};

// AI settings is offered only to someone who can manage Culpeo and only while AI is available: with Admin holding no
// key or model, the dialog could switch nothing on, so no button or command leads there and the header says why once.
export function canOpenAiSettings(role: string, policy: { aiBlocked: AiBlock | null } | null | undefined): boolean {
  return role === "admin" && !!policy && !policy.aiBlocked;
}

// Why Auto cannot be chosen yet, in AI settings and the policy write's refusal: what is missing and who records it.
export function autoNeedsEvaluationWords(days: number): string {
  return `Auto is unavailable: no passing live evaluation is on record for the last ${days} days. Whoever runs this server records one from its command line (npm run evaluate:assistance in Culpeo's app; the steps are under "Record an evaluation" on the Running Culpeo page of the docs). A passing one keeps Auto available for ${days} days.`;
}

/** When the evaluation on record stops counting, the day Auto is suspended unless a new one is recorded first. */
export function evaluationLapsesOn(ranAt: string, days: number): Date {
  return new Date(new Date(ranAt).getTime() + days * 86_400_000);
}

// What an operator reads for a run or handoff reason: `reasons` explains and says what to do next; `reasonLabel`
// is the few words a history line or a Slack notice has room for. The stored codes stay the audit vocabulary; neither
// leaks to screen. Server and UI both read this file (lib/slack/render.ts names the handoff reason with reasonLabel).
export const reasons: Record<string, string> = {
  missing_evidence:
    "No approved source supports this reply. Add or publish relevant knowledge, or write a reply yourself.",
  conflicting_evidence:
    "The evidence conflicts. Review the sources and write a reply yourself, or request another draft after resolving the conflict.",
  unsafe_request: "This request needs human review. Write a reply yourself.",
  person_requested: "The visitor asked for a person. Reply to them yourself.",
  invalid_output:
    "The response could not be validated. Review the conversation and try again.",
  ai_unavailable:
    "AI is off: it runs through Foxden Admin, and this installation is not connected to Admin. You can still write a reply.",
  provider_failed:
    "The provider could not complete this request. You can try again or write a reply.",
  provider_timeout:
    "The provider took too long. You can try again or write a reply.",
  interrupted:
    "This run was interrupted. Request another when the worker is available.",
  conversation_changed:
    "The conversation or its owner changed. Request a new suggestion.",
  knowledge_changed:
    "The approved knowledge changed. Request a new suggestion.",
  knowledge_expired:
    "A supporting source is no longer eligible. Request a new suggestion.",
  ai_policy_changed:
    "Inbox AI settings changed. Request a new suggestion when assistance is enabled.",
  budget:
    "This inbox's daily limit on agent replies was reached, so people answer until midnight UTC. A manager can raise the auto daily limit in AI settings.",
  access_changed: "Access changed. Refresh the workspace.",
  guard:
    "The agent reached this conversation's daily reply guard and handed it to people.",
  auto_suspended:
    "Auto mode is suspended: no passing live evaluation for the current evaluation corpus is on record. People answer until the team that runs this installation records a new one.",
  model_changed:
    "The reply came from a model the evaluation on record did not measure, so the agent withheld it. People answer until a live evaluation is recorded for the model now serving, or the routing goes back.",
  model_not_evaluated:
    "The reply came from a model Foxden Admin does not list as evaluated for Culpeo's visitor replies, so the agent withheld it. People answer until an Admin owner marks that model evaluated in Admin → AI, or routes Culpeo back to one that is.",
  admin_ai_off:
    "Foxden Admin has switched AI off for Culpeo, so nothing was sent. An Admin owner can switch it back on in Admin → AI; you can still write a reply.",
  admin_limit_reached:
    "Culpeo has reached its AI limit in Foxden Admin, so nothing was sent. An Admin owner can raise it in Admin → AI; you can still write a reply.",
  admin_no_model:
    "Foxden Admin has no model it can use for Culpeo right now, so nothing was sent. An Admin owner can fix the routing or the vendor key in Admin → AI.",
  admin_refused:
    "Foxden Admin did not accept Culpeo's request. Check that Culpeo is connected to Admin (its origin and feed secret); you can still write a reply.",
  taken_over:
    "A person took this conversation over while the agent was answering; the agent's run was retired.",
  superseded:
    "Newer visitor messages arrived while the agent was answering; a fresh run answers the latest.",
};
const labels: Record<string, string> = {
  missing_evidence: "no approved source",
  conflicting_evidence: "sources conflict",
  unsafe_request: "needs a person",
  person_requested: "visitor asked for a person",
  invalid_output: "reply failed checks",
  ai_unavailable: "AI unavailable",
  provider_failed: "AI unavailable",
  provider_timeout: "AI timed out",
  interrupted: "interrupted",
  budget: "daily agent reply limit reached",
  guard: "reply limit for this conversation",
  auto_suspended: "auto mode suspended",
  model_changed: "unevaluated model",
  model_not_evaluated: "unevaluated model",
  admin_ai_off: "AI off in Foxden Admin",
  admin_limit_reached: "Foxden Admin AI limit reached",
  admin_no_model: "no model in Foxden Admin",
  admin_refused: "Foxden Admin refused",
};

// The reasons whose fix is in Codefox Admin → AI: Admin's own refusals
// (lib/ai/words.ts) and a reply withheld because Admin does not list the model
// as evaluated. The UI links each one there.
export const ADMIN_USAGE_REASONS: ReadonlySet<string> = new Set(["admin_ai_off", "admin_limit_reached", "admin_no_model", "admin_refused", "model_not_evaluated"]);
export function reasonLabel(code: string | null | undefined) {
  if (!code) return "reply failed checks";
  return labels[code] ?? code.replaceAll("_", " ");
}
