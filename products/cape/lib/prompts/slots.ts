/**
 * Client-safe. The number's `greeting` is not one of these: the agent reads it, and Cape never speaks it to the
 * caller.
 */
export const PROMPT_SLOTS = ["welcome", "menu", "closed", "no_agents", "timeout", "voicemail"] as const;
export type PromptSlot = typeof PROMPT_SLOTS[number];

export const SLOT_LABELS: Record<PromptSlot, { label: string; hint: string }> = {
  welcome: { label: "Welcome message", hint: "Played during open hours before the caller joins the queue (Open / closed template)." },
  menu: { label: "Menu", hint: "The options read to the caller before they press a key (1–5 menu template)." },
  closed: { label: "Closed message", hint: "Played outside open hours, before the caller leaves a voicemail." },
  no_agents: { label: "Nobody available", hint: "Played when no agent is logged in, before the caller leaves a voicemail." },
  timeout: { label: "Long wait", hint: "Played when the caller has waited the queue's longest wait, before they leave a voicemail." },
  voicemail: { label: "Voicemail option", hint: "Played when the caller picks a menu option that goes to voicemail." },
};

export function slotsForTemplate(template: "straight-to-queue" | "open-closed" | "menu"): PromptSlot[] {
  const voicemail: PromptSlot[] = ["closed", "no_agents", "timeout"];
  if (template === "open-closed") return ["welcome", ...voicemail];
  if (template === "menu") return ["menu", "voicemail", ...voicemail];
  return voicemail;
}

export function slotForVoicemail(reason: "closed-hours" | "no-agents" | "timed-out" | "menu"): PromptSlot {
  return reason === "closed-hours" ? "closed" : reason === "no-agents" ? "no_agents" : reason === "timed-out" ? "timeout" : "voicemail";
}

/** At most this many characters of words per prompt, the plans' own bound (`PROMPT_MAX_CHARS`). */
export const PROMPT_TEXT_MAX = 400;

/** What both carriers' `<Play>` takes reliably. */
export const UPLOAD_MAX_BYTES = 5 * 1024 * 1024;
export const UPLOAD_MAX_MS = 60_000;
