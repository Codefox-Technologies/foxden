import { z } from "zod/v3";
import { voiceUrl } from "@/lib/driver/paths";
import type { DriverId } from "@/lib/driver/types";
import type { SayLanguage } from "@/lib/prompts/say-language";
import { PROMPT_MAX_CHARS, planPrompt, promptBoundSeconds, promptSchema, type PromptAudio } from "./voicemail";

/**
 * M1 menu templates (`00` §5 M1 admin: "IVR templates (straight to queue,
 * open/closed, 1–5 menu)"), as data on the number (SQL 0013):
 *
 *  - `straight-to-queue` — today's path, and the default: closed hours
 *    (CH-1) and nobody logged in (MW-2) still decide first, then the queue;
 *  - `open-closed` — the same decision, plus an optional spoken greeting
 *    while open (`openMessage`), as a bounded `<Say>` before the join;
 *  - `menu` — when the line is open and staffed, a spoken prompt and one
 *    DTMF digit, 1–5, each option going to the queue or to voicemail.
 *
 * The worker decides and the route renders only the committed plan (ruling
 * 26). The menu document is statically enumerated and every verb is bounded
 * (9N §4.3): `<Gather>` carries its timeout, and BOTH its no-input and its
 * invalid-input paths lead to the queue — `actionOnEmptyResult` posts an
 * empty choice to the action, and a trailing `<Redirect>` to the same action
 * covers a Gather that falls through regardless.
 */
export const MENU_TEMPLATES = ["straight-to-queue", "open-closed", "menu"] as const;
export type MenuTemplate = typeof MENU_TEMPLATES[number];
export const MENU_DIGITS = ["1", "2", "3", "4", "5"] as const;
export const DEFAULT_MENU_TIMEOUT_SECONDS = 5;

const target = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("queue"), queueId: z.string().regex(/^que_[A-Za-z0-9]{16}$/).optional() }).strict(),
  z.object({ kind: z.literal("voicemail") }).strict(),
]);
export type MenuTarget = z.infer<typeof target>;
const option = z.object({ digit: z.enum(MENU_DIGITS), label: z.string().trim().min(1).max(80).optional(), target }).strict();
const menuSettings = z.object({
  prompt: z.string().trim().min(1).max(PROMPT_MAX_CHARS),
  options: z.array(option).min(1).max(5).refine(o => new Set(o.map(x => x.digit)).size === o.length, "duplicate_digit"),
  timeoutSeconds: z.number().int().min(1).max(10).optional(),
}).strict();
const openClosedSettings = z.object({ openMessage: z.string().trim().min(1).max(PROMPT_MAX_CHARS).optional() }).strict();

export type NumberRouting =
  | { template: "straight-to-queue" }
  | { template: "open-closed"; openMessage: string | null }
  | { template: "menu"; prompt: string; options: z.infer<typeof option>[]; timeoutSeconds: number };

/** The number's committed routing, or null when its settings are invalid (the caller then goes straight to the queue). */
export function parseNumberRouting(template: string, settings: unknown): NumberRouting | null {
  if (template === "straight-to-queue") return { template };
  if (template === "open-closed") {
    const s = openClosedSettings.safeParse(settings ?? {});
    return s.success ? { template, openMessage: s.data.openMessage ?? null } : null;
  }
  if (template === "menu") {
    const s = menuSettings.safeParse(settings);
    return s.success ? { template, prompt: s.data.prompt, options: s.data.options, timeoutSeconds: s.data.timeoutSeconds ?? DEFAULT_MENU_TIMEOUT_SECONDS } : null;
  }
  return null;
}
/** For a seed or a future admin form: throws with the reason. */
export function validateNumberRouting(template: MenuTemplate, settings: unknown): void {
  if (template === "open-closed") openClosedSettings.parse(settings ?? {});
  if (template === "menu") menuSettings.parse(settings);
}

const schema = z.object({
  version: z.literal(1), kind: z.literal("menu"), planRevision: z.number().int().positive(),
  interactionId: z.string(), legId: z.string(), operationId: z.string(), commandId: z.string(),
  prompt: promptSchema,
  gather: z.object({ timeout: z.number().int().min(1).max(10), numDigits: z.literal(1), action: z.string().url() }).strict(),
  options: z.array(z.object({ digit: z.enum(MENU_DIGITS), target }).strict()).min(1).max(5),
  boundSeconds: z.number().int().positive(),
}).strict().superRefine((p, ctx) => {
  if (p.prompt.boundSeconds !== promptBoundSeconds(p.prompt.text, p.prompt.audio)) ctx.addIssue({ code: "custom", message: "prompt_bound_mismatch" });
  if (p.boundSeconds !== p.prompt.boundSeconds + p.gather.timeout) ctx.addIssue({ code: "custom", message: "menu_bound_mismatch" });
});
export type MenuDocumentPlan = z.infer<typeof schema>;

export function buildMenuPlan(input: { interactionId: string; legId: string; operationId: string; commandId: string; planRevision: number;
  baseUrl: string; routing: Extract<NumberRouting, { template: "menu" }>;
  /** Whose menu route the Gather posts to; the instance driver unless given (golden tests). Twilio's is still `/api/voice/menu`. */
  driver?: DriverId;
  /** 0078: the menu slot's prompt from the library — its words replace the settings' `prompt`, and its audio plays when there is some. */
  spoken?: { text: string; audio?: PromptAudio } | null;
  /** The language of the tenant's home country (`sayLanguageFor`); absent reads in the default voice. */
  language?: SayLanguage }): MenuDocumentPlan {
  const prompt = planPrompt(input.spoken?.text.slice(0, PROMPT_MAX_CHARS) ?? input.routing.prompt, input.spoken?.audio, input.language);
  const gather = { timeout: input.routing.timeoutSeconds, numDigits: 1 as const, action: voiceUrl(input.baseUrl, "menu", input.driver) };
  // OB-8: the engine renders it with the instance driver inside the same decision.
  return schema.parse({ version: 1, kind: "menu", planRevision: input.planRevision, interactionId: input.interactionId, legId: input.legId,
    operationId: input.operationId, commandId: input.commandId, prompt, gather,
    options: input.routing.options.map(o => ({ digit: o.digit, target: o.target })), boundSeconds: prompt.boundSeconds + gather.timeout });
}
export function parseMenuPlan(value: unknown): MenuDocumentPlan { return schema.parse(value); }

/** The caller's choice → where they go. No input and an invalid digit both go to the queue. */
export function routeChoice(plan: MenuDocumentPlan, digits: string | null): { result: "chosen" | "no-input" | "invalid"; digit: string | null; target: MenuTarget } {
  if (!digits) return { result: "no-input", digit: null, target: { kind: "queue" } };
  const hit = plan.options.find(o => o.digit === digits);
  return hit ? { result: "chosen", digit: hit.digit, target: hit.target } : { result: "invalid", digit: /^[0-9*#]$/.test(digits) ? digits : null, target: { kind: "queue" } };
}
