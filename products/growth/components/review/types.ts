/**
 * The item's own server actions, bound to what the review drew. The drawer adds only what the person
 * chose (a reason, another time) and calls the action once the Undo window has passed.
 */

export type ActionAnswer = { error?: string; notice?: string };

export type Call =
  /** A form action (`(prev, form)`): these fields, plus the reason or the time the person chose. */
  | { shape: "form"; act: (prev: ActionAnswer, form: FormData) => Promise<ActionAnswer>; fields: Record<string, string> }
  /** An action bound to everything it needs. */
  | { shape: "bare"; act: () => Promise<ActionAnswer> }
  /** An action that takes one object: this one, plus the reason or the time the person chose. */
  | { shape: "input"; act: (input: never) => Promise<ActionAnswer>; input: Record<string, unknown> };

export interface Decision {
  /** Said above the button where a confirmation would have asked it: who it reaches and when. */
  confirm: string;
  /** Why it cannot go as it is; Release is off. */
  blocked: string | null;
  release: Call;
  /** The toast once released, then the time it goes on the person's clock when there is one. */
  done: { words: string; at?: string | null };
  sendBack: Call | null;
  /** Send back's own words where the act is something else ("Leave them out"). */
  sendBackLabel?: string;
  sendBackDone: string;
  /** True for all but a held journey's "Leave them out". */
  reason: boolean;
  /** The longest reason this kind's send back takes, checked before the Undo window starts. */
  reasonMax?: number;
  /**
   * Campaigns and posts: the time it asks for, the choice of now or another time, and who it reaches, said
   * again when the time changes.
   */
  when?: { kind: "campaign" | "post"; askedFor: string | null; reach: string; cannotCallBack: string };
}

export type WhenChoice = { pick: "asked" | "now" | "later"; at: string };

export function withChoices(call: Call, opts: { reason?: string; when?: WhenChoice; kind?: "campaign" | "post" }): Call {
  if (call.shape === "bare") return call;
  if (call.shape === "form") {
    const fields = { ...call.fields };
    if (opts.reason !== undefined) fields.reason = opts.reason;
    if (opts.when && opts.kind === "campaign") {
      fields.when = opts.when.pick;
      fields.at = opts.when.pick === "later" ? opts.when.at : "";
    }
    return { ...call, fields };
  }
  const input: Record<string, unknown> = { ...call.input };
  if (opts.reason !== undefined) input.reason = opts.reason;
  if (opts.when && opts.kind === "post") {
    input.asAsked = opts.when.pick === "asked";
    input.at = opts.when.pick === "later" ? opts.when.at : "";
  }
  return { ...call, input };
}

export function runCall(call: Call): Promise<ActionAnswer> {
  if (call.shape === "bare") return call.act();
  if (call.shape === "input") return (call.act as (input: Record<string, unknown>) => Promise<ActionAnswer>)(call.input);
  const form = new FormData();
  for (const [k, v] of Object.entries(call.fields)) form.set(k, v);
  return call.act({}, form);
}

export function sendBackWords(chips: readonly string[], reason: string): string {
  return [...chips, reason.trim()].filter(Boolean).join(". ");
}

/**
 * Null when it may start. Checked before the Undo window, so a refusal never comes after the person has
 * moved on. The kind's own limit counts the chips too.
 */
export function sendBackRefusal(words: string, opts: { required: boolean; max?: number; chips?: boolean }): string | null {
  if (opts.required && !words) return "Say what should change.";
  if (opts.max !== undefined && words.length > opts.max) return `Keep the reason under ${opts.max} characters${opts.chips === false ? "" : ", the chips included"}.`;
  return null;
}
