import type { CallCategory } from "@codefox/shared/contracts/events.ts";
import type { OutcomeFlags } from "@/lib/campaigns/types";

/**
 * Plan 06 §3: the canonical roll-up Fennec maps to its own outcomes (`04` §4.1), derived from the outcome's `01` §1.3
 * flags — so an admin's own outcome set needs no mapping screen, and the built-ins mean what their flags say. The order
 * is the precedence: what the person asked (do not call) outranks how the call went, a machine is never a conversation,
 * and a promise to call back outranks a success. The full disposition (code and label) travels beside it.
 */
export function categoryOf(f: OutcomeFlags): CallCategory {
  if (f.optOut) return "do_not_contact";
  if (f.machine) return "voicemail";
  if (f.callback) return "callback";
  if (f.success) return "positive";
  if (f.humanAnswered && !f.contact) return "wrong_number";
  if (f.contact && f.terminal) return "negative";
  if (f.humanAnswered) return "connected";
  return "no_answer";
}
