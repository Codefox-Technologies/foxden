import { AI_OFF_WORDS } from "@codefox/shared/ai/mode.ts";
import type { Actor } from "@/lib/access/actor";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { mayUseAssistant, DRAFT_TIMEOUT_MS } from "@/lib/ai/availability";
import { callModel } from "@/lib/ai/call";
import { aiMode } from "@/lib/ai/mode";
import { takeQuota } from "@/lib/ai/quota";
import { admissionRefusal, loadAiSettings } from "@/lib/ai/settings";
import { gatewayBlocked } from "@/lib/ai/status";
import { isDomainError } from "@/lib/core/errors";
import { withReadSnapshot } from "@/lib/db/tx";
import type { Fixtures } from "@/templates/sample";
import { composeTemplate, SPEC_COLOURS, SPEC_FIELD_TYPES, SPEC_VIEWS, TEMPLATE_DRAFT_OUTPUT, type TemplateSpec } from "./compose";
import { TEMPLATE_CATEGORIES } from "./look";

/**
 * The result is only ever a proposal on screen; nothing here writes anything but callModel's ledger row.
 * The prompt carries the person's words and code-defined vocabularies only: nothing from the workspace
 * reaches the model.
 */

export type DraftOutcome =
  | { ok: true; spec: TemplateSpec; file: Record<string, unknown>; fixtures: Fixtures | null }
  | { ok: false; code: string; message: string };

/** And the words to show when it can't. */
export async function draftAvailability(actor: Actor): Promise<{ available: boolean; reason: string | null; off: boolean }> {
  if (!mayUseAssistant(actor) || !capabilitiesOf(actor).has("config.propose")) return { available: false, reason: "Drafting a template is for people who can set up boards.", off: false };
  const mode = aiMode();
  if (mode === "off") return { available: false, reason: offWords(), off: true };
  const no = admissionRefusal(await withReadSnapshot((tx) => loadAiSettings(tx, actor.principal.workspaceId)), "assistant", mode);
  const reason = no?.message ?? await gatewayBlocked("best");
  return { available: reason === null, reason, off: false };
}

export const offWords = (): string => `${AI_OFF_WORDS.replace(/\s*\u2014\s*/, ", ")}.`;

const SYSTEM = [
  "You design a starting template for a work-management board from a person's description of the work they need to track.",
  "Answer with one template_draft object. Keep it practical and generic: no real people, companies, brands or addresses.",
  "name: what the board is called (a few words, title case not required). record: what one row is, singular (\"Service\", \"Candidate\").",
  "description: one or two plain sentences on what the board is for. category: the closest of the categories given.",
  "stages: 3 to 7 statuses in the order work moves through them; mark the finishing ones done (at least one). Colours from the palette given, or null.",
  "fields: 4 to 10 columns the work really needs, each with the plainest type that fits (a person, a date, a number, money as currency, a choice as select with its options).",
  "groupBy: \"stage\", the name of one select field, or null. views: up to three of the kinds given that suit the work (a calendar or timeline only when there is a date).",
  "samples: 8 to 12 believable example rows in British English, each naming its stage and some of its field values. Dates are whole days from today as a number in a string (\"-3\", \"14\").",
  "Emails end in .example and links start https:// and use a .example domain. Never use an em dash; use commas or colons.",
].join("\n");

export async function draftTemplate(actor: Actor, brief: string): Promise<DraftOutcome> {
  const words = brief.trim();
  if (!words) return { ok: false, code: "empty", message: "Say what you need to track first." };
  const can = await draftAvailability(actor);
  if (!can.available) return { ok: false, code: can.off ? "ai_off" : "not_available", message: can.reason! };
  const ticket = await takeQuota({ feature: "assistant", principal: actor });
  if (!ticket.ok) return { ok: false, code: ticket.code, message: ticket.message };
  const r = await callModel({
    feature: "assistant", principal: actor, tier: "best", system: SYSTEM, ask: words,
    data: [
      { label: "categories", value: TEMPLATE_CATEGORIES.map((c) => ({ key: c.key, name: c.name })) },
      { label: "palette", value: SPEC_COLOURS },
      { label: "field_types", value: SPEC_FIELD_TYPES },
      { label: "view_kinds", value: SPEC_VIEWS },
    ],
    output: TEMPLATE_DRAFT_OUTPUT, quota: ticket.ticket, timeoutMs: DRAFT_TIMEOUT_MS,
  });
  if (!r.ok) return { ok: false, code: r.code, message: r.message };
  try {
    const built = composeTemplate(r.value);
    return { ok: true, spec: r.value, ...built };
  } catch (e) {
    if (!isDomainError(e)) throw e;
    return { ok: false, code: "invalid_output", message: "The draft couldn't be made into a template. Try saying it another way, or use the guided start." };
  }
}
