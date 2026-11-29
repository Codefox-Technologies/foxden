/**
 * The rules that work through e-signature paper: an NDA or SOW drafted at a
 * stage, the quote shell beside the SOW, and Closed Won proposed when a SOW
 * comes back signed (migrations 0079, 0080, 0083 write them on every
 * database). Without what they need they do nothing (`stagePaper` and
 * `prepareQuoteShell` return early, and nothing fires `sow_signed`), so they
 * are shown inactive, with what would make them work, rather than hidden or
 * looking live (product direction: the Codefox suite first, your own
 * tool beside it).
 *
 * Two needs:
 * - drafting: only Corsac Sign drafts paper (`features.corsacPaper()`); no
 *   other tool has a way in.
 * - hearing a signature: Corsac Sign, or any e-signature tool that posts the
 *   suite's signed `document.completed` event (`packages/shared/src/contracts/
 *   events.ts`, HMAC header from `contracts/hmac.ts`) to /api/webhooks/corsac
 *   with CORSAC_WEBHOOK_SECRET, its template set as a closing paper kind
 *   (`set_paper_kind`).
 */
import { env, features } from "@/config/env";

const DRAFTING_ACTIONS: ReadonlySet<string> = new Set(["prepare_paper", "prepare_quote_shell", "propose_stage"]);

type PaperNeed = "drafting" | "signature";

/** What this instance can do with paper. */
interface PaperReach {
  drafting: boolean;
  signature: boolean;
}

export function paperReach(): PaperReach {
  const drafting = features.corsacPaper();
  return { drafting, signature: drafting || Boolean(env().CORSAC_WEBHOOK_SECRET) };
}

export function paperNeed(rule: { trigger: string; actions: unknown }): PaperNeed | null {
  if (rule.trigger === "sow_signed") return "signature";
  const actions = Array.isArray(rule.actions) ? (rule.actions as Array<{ type?: unknown }>) : [];
  return actions.length > 0 && actions.every((a) => DRAFTING_ACTIONS.has(String(a?.type))) ? "drafting" : null;
}

export const INACTIVE_REASON: Record<PaperNeed, string> = {
  drafting:
    "Needs Corsac, Foxden's app for signing documents, which drafts the document. Add Corsac and connect it on Foxden Admin's Server › Products; no other e-signature tool can draft it here.",
  signature:
    "Needs Corsac, Foxden's app for signing documents, to hear that the document was signed. Add Corsac and connect it on Foxden Admin's Server › Products, or connect your own e-signature tool: it posts the suite's signed document.completed event to /api/webhooks/corsac with CORSAC_WEBHOOK_SECRET, its template set as a closing agreement kind.",
};

/** Why a rule does nothing on this instance, or null when it can run. */
export function inactiveReason(rule: { trigger: string; actions: unknown }, reach: PaperReach): string | null {
  const need = paperNeed(rule);
  return need && !reach[need] ? INACTIVE_REASON[need] : null;
}

/** Every rule, each with `inactive`: why it does nothing here, or null. */
export function withPaperState<T extends { trigger: string; actions: unknown }>(
  rules: readonly T[],
  reach: PaperReach,
): Array<T & { inactive: string | null }> {
  return rules.map((rule) => ({ ...rule, inactive: inactiveReason(rule, reach) }));
}
