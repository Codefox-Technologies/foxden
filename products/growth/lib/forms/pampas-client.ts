import {
  growthPampasFormSchema,
  growthPampasOriginsSchema,
  growthPampasRefusalSchema,
  type GrowthPampasForm,
  type GrowthPampasFormAnswer,
} from "@codefox/shared/contracts/pampas-growth.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { formMake, formOrigins } from "@codefox/shared/suite/growth-messages.ts";
import type { SuiteMessage } from "@codefox/shared/suite/message.ts";
import { env } from "@/lib/config/env";
import { pampasOrigin, practicePampasDir, PRACTICE_PAMPAS_ORIGIN } from "./pampas-link";
import { practicePampasMake, practicePampasOrigins } from "./practice-pampas";

/**
 * Asked by Growth's server and worker only, never a browser, at an origin the operator set
 * (`PAMPAS_ORIGIN` or the suite's apex): never input, so the outbound guard for a typed address does not
 * apply. The practice Pampas (`PAMPAS_FAKE_DIR`) answers in this process: nothing leaves the box.
 * `off`: no link. `unreachable`: no answer in time, no connection, or its own fault. `refused`: it said
 * no. `busy`: asked to slow down. `unreadable`: an answer the contract refuses. `invalid`: the body
 * would not pass the contract, so nothing was sent.
 */
export type PampasTrouble = "off" | "unreachable" | "refused" | "busy" | "unreadable" | "invalid";
export type PampasAsked<T> = { ok: true; data: T } | { ok: false; why: PampasTrouble; status?: number; error?: string };

/** Making a form is the longer one. */
export const PAMPAS_MAKE_TIMEOUT_MS = 20_000;
export const PAMPAS_ASK_TIMEOUT_MS = 10_000;

/** Never a real secret. */
const PRACTICE_SECRET = "practice-pampas-signs-nothing-that-leaves";

export interface PampasLink {
  origin: string;
  secret: string;
  practice: boolean;
}

/** Null while it is off. */
export function pampasLink(): PampasLink | null {
  if (practicePampasDir()) return { origin: PRACTICE_PAMPAS_ORIGIN, secret: PRACTICE_SECRET, practice: true };
  const secret = env().GROWTH_PAMPAS_SECRET;
  const origin = pampasOrigin();
  return secret && origin ? { origin: origin.replace(/\/+$/, ""), secret, practice: false } : null;
}

type Fetch = typeof fetch;
let fetchForTests: Fetch | null = null;
/** Tests only. */
export function setPampasFetchForTests(f: Fetch | null): void {
  fetchForTests = f;
}

async function ask<Ask, Answer>(message: SuiteMessage<Ask, Answer>, data: Ask, timeoutMs: number): Promise<PampasAsked<Answer>> {
  const link = pampasLink();
  if (!link || link.practice) return { ok: false, why: "off" };
  const r = await askPeer(message, data, { from: "growth", to: "pampas", peer: link, timeoutMs, fetchImpl: fetchForTests ?? undefined });
  if (r.ok) return { ok: true, data: r.data };
  if (r.why === "status") {
    const refusal = growthPampasRefusalSchema.safeParse(r.body);
    const why: PampasTrouble = r.status === 429 || (refusal.success && refusal.data.error === "too_many") ? "busy" : r.status >= 500 ? "unreachable" : "refused";
    return { ok: false, why, status: r.status, ...(refusal.success ? { error: refusal.data.error } : {}) };
  }
  return { ok: false, why: r.why === "unreadable" ? "unreadable" : "unreachable" };
}

/** Once per `growth_form_key`: a repeat answers the form made already, unchanged (`made: false`). */
export async function makePampasForm(body: GrowthPampasForm): Promise<PampasAsked<GrowthPampasFormAnswer>> {
  const read = growthPampasFormSchema.safeParse(body);
  if (!read.success) return { ok: false, why: "invalid" };
  if (practicePampasDir()) return { ok: true, data: practicePampasMake(practicePampasDir()!, read.data) };
  return ask(formMake, read.data, PAMPAS_MAKE_TIMEOUT_MS);
}

/** The whole list, each time (Pampas keeps it apart from its own). */
export async function setPampasOrigins(growthFormKey: string, origins: readonly string[]): Promise<PampasAsked<void>> {
  const read = growthPampasOriginsSchema.safeParse({ v: 1, growth_form_key: growthFormKey, origins: [...origins] });
  if (!read.success) return { ok: false, why: "invalid" };
  if (practicePampasDir()) {
    practicePampasOrigins(practicePampasDir()!, read.data.growth_form_key, read.data.origins);
    return { ok: true, data: undefined };
  }
  const answer = await ask(formOrigins, read.data, PAMPAS_ASK_TIMEOUT_MS);
  return answer.ok ? { ok: true, data: undefined } : answer;
}
