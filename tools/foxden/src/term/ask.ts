/**
 * The one prompt seam every command asks through: clack's prompts by default,
 * a scripted answerer in tests. Per cli-ux/clig.dev a command prompts when a
 * person is there and takes a flag when one is not, so both paths must agree
 * and the interactive one must be testable without a terminal. Six shapes
 * only; a `Choice` may be `recommended`, which is the label suffix and the
 * starting cursor; `cancelled()` hides clack's cancel symbol from callers.
 */

import type { Capabilities } from "./capabilities.ts";
import { failJson, note, type FailOptions } from "./json.ts";
import { asciify, paint, type Role } from "./render.ts";
import { defaultStreams } from "./streams.ts";

export interface Choice<T extends string = string> {
  value: T;
  label: string;
  hint?: string;
  /** The answer most operators should take. Drawn as `(recommended)` after
   * the label, and the cursor starts on it, so the default is one Enter away
   * and nobody has to stop and weigh the list. At most one in a select. */
  recommended?: boolean;
}

/** The suffix a recommended row carries, so every list says it the same way. */
export const RECOMMENDED = "(recommended)";

/** The label as drawn: `(recommended)` appended to the one row that is. */
export function labelOf(choice: Choice): string {
  return choice.recommended ? `${choice.label} ${RECOMMENDED}` : choice.label;
}

/** Set by `main` for `--recommended` (or FOXDEN_RECOMMENDED): the terminal the
 * taken answers are said on. Null, every question is asked. Module state on
 * purpose: a dozen commands reach `clackAsk` with no caps of their own, and
 * the switch is the run's, decided once, like `json.ts`'s sink. */
let taking: Capabilities | null = null;

/** `--recommended`: every question with a recommended answer takes it unasked,
 * and one line says what was taken. A question with none is still asked, and
 * a confirmation is never answered here (that is `--yes`). */
export function takeRecommended(caps: Capabilities | null): void {
  taking = caps;
}

/** The recommended answer when `--recommended` is on, said on stderr; undefined otherwise. */
export function takenAnswer<T extends string>(message: string, choices: ReadonlyArray<Choice<T>>): T | undefined {
  if (taking === null) return undefined;
  const pick = choices.find((c) => c.recommended);
  if (pick === undefined) return undefined;
  sayTaken(message, pick.label);
  return pick.value;
}

/** `✓ Which cloud…? Hetzner (recommended)`, dim, on stderr. */
export function sayTaken(message: string, answer: string): void {
  if (taking === null) return;
  const caps = taking;
  const mark = caps.unicode ? "✓" : "+";
  const line = asciify(caps, `  ${mark} ${message.replace(/\s*\(.*\)\s*$/, "")} ${answer} ${RECOMMENDED}`);
  defaultStreams().err(`${paint(caps, line, "dim")}\n`);
}

/** Whether `--recommended` is on, for a prompt whose default is a value rather than a row (init's text questions). */
export function takingRecommended(): boolean {
  return taking !== null;
}

/** The recommended row's value, if a row is. */
export function recommendedValue<T extends string>(choices: ReadonlyArray<Choice<T>>): T | undefined {
  return choices.find((c) => c.recommended)?.value;
}

/** `choices` with `value` marked recommended (and no other row). A value not
 * in the list leaves it unmarked rather than inventing a row. */
export function recommend<T extends string>(choices: ReadonlyArray<Choice<T>>, value: T | undefined): Choice<T>[] {
  return choices.map((c) => {
    const { recommended: _, ...rest } = c;
    return c.value === value ? { ...rest, recommended: true } : rest;
  });
}

export interface Ask {
  /** One of a short list: arrow keys. `maxItems` caps the rows drawn at once,
   * so a long list scrolls inside the picker instead of pushing the screen away. */
  select<T extends string>(opts: {
    message: string;
    options: ReadonlyArray<Choice<T>>;
    initialValue?: T;
    maxItems?: number;
  }): Promise<T | symbol>;
  /** Several of a short list: space toggles, enter submits. For a question
   * that is genuinely plural (which services to recreate); a question with one
   * answer stays a `select`, which costs one keypress instead of two. */
  multiselect<T extends string>(opts: {
    message: string;
    options: ReadonlyArray<Choice<T>>;
    initialValues?: readonly T[];
    /** Submitting an empty selection is refused rather than read as "none". */
    required?: boolean;
  }): Promise<T[] | symbol>;
  /** One of a long list: type to filter. */
  autocomplete<T extends string>(opts: {
    message: string;
    options: ReadonlyArray<Choice<T>>;
    placeholder?: string;
  }): Promise<T | symbol>;
  text(opts: {
    message: string;
    placeholder?: string;
    initialValue?: string;
    validate?: (value: string) => string | undefined;
  }): Promise<string | symbol>;
  /** Masked: for a secret. */
  password(opts: { message: string }): Promise<string | symbol>;
  confirm(opts: { message: string; initialValue?: boolean }): Promise<boolean | symbol>;
}

export function cancelled(value: unknown): value is symbol {
  // clack's cancel IS a symbol, so `isCancel` only re-asks what the first test
  // already answered: and asking it statically pulled @clack/prompts into
  // every module that wanted this one-line check, prompt or no prompt.
  return typeof value === "symbol";
}

/** The gate before a destructive step that `--yes` did not wave through: ask
 * where a person can answer, refuse where nothing can (no terminal is not
 * consent). Returns "go", or the exit code to return: 130 when the question
 * was cancelled, 0 when it was answered no (after `declined` is said), and the
 * refusal's code otherwise. The refusal is `<refusal>, and nothing here can
 * confirm it.` plus the `--yes` hint, any `hints` lines, `code: 2` and
 * `needsConfirmation: true` ahead of `extra`. `fail` replaces `failJson` for a
 * command that refuses through its own closure. */
export async function confirmGate(g: {
  canAsk: boolean;
  ask: Ask;
  question: string;
  initialValue?: boolean;
  declined: string;
  json: boolean;
  caps: Capabilities;
  refusal: string;
  hints?: readonly string[];
  extra?: Record<string, unknown>;
  role?: Role;
  fail?: (message: string, opts: Omit<FailOptions, "caps">) => number;
}): Promise<"go" | number> {
  if (!g.canAsk) {
    const message =
      `${g.refusal}, and nothing here can confirm it.\n  → re-run with --yes to confirm, or run it on a terminal that can ask` +
      (g.hints ?? []).map((h) => `\n${h}`).join("");
    const opts: Omit<FailOptions, "caps"> = {
      ...(g.role !== undefined ? { role: g.role } : {}),
      extra: { needsConfirmation: true, ...g.extra },
      code: 2,
    };
    return g.fail ? g.fail(message, opts) : failJson(g.json, message, { ...opts, caps: g.caps });
  }
  const ok = await g.ask.confirm({
    message: g.question,
    ...(g.initialValue !== undefined ? { initialValue: g.initialValue } : {}),
  });
  if (cancelled(ok)) return 130;
  if (!ok) {
    note(g.declined, undefined, g.caps);
    return 0;
  }
  return "go";
}

/** clack's option shape, built without an `undefined` hint
 * (exactOptionalPropertyTypes refuses one). Returns `never` on purpose:
 * clack's `Option<T>` is a conditional type TS cannot resolve for generic T,
 * so nothing structural is assignable: the tests drive the shape. */
function toOptions<T extends string>(choices: ReadonlyArray<Choice<T>>): never {
  return choices.map((c) => {
    const option: { value: T; label: string; hint?: string } = { value: c.value, label: labelOf(c) };
    if (c.hint) option.hint = c.hint;
    return option;
  }) as never;
}

/** Loaded on the first prompt, not on import: the thirteen modules that import
 * this file mostly want `cancelled`, and a piped run never prompts at all. */
const clack = () => import("@clack/prompts");

export const clackAsk: Ask = {
  // An explicit `initialValue` (what is set today) still wins; with none the
  // cursor starts on the recommended row.
  select: async (opts) => {
    const taken = takenAnswer(opts.message, opts.options);
    if (taken !== undefined) return taken;
    const initial = opts.initialValue ?? recommendedValue(opts.options);
    return (await clack()).select({
      message: opts.message,
      options: toOptions(opts.options),
      ...(initial !== undefined ? { initialValue: initial } : {}),
      ...(opts.maxItems !== undefined ? { maxItems: opts.maxItems } : {}),
    }) as Promise<never>;
  },
  // Several rows may be recommended here; with no explicit picks they start ticked.
  multiselect: async (opts) => {
    const recommended = opts.options.filter((o) => o.recommended).map((o) => o.value);
    if (taking !== null && recommended.length > 0) {
      sayTaken(opts.message, opts.options.filter((o) => o.recommended).map((o) => o.label).join(", "));
      return recommended;
    }
    const initial = opts.initialValues ?? (recommended.length > 0 ? recommended : undefined);
    return (await clack()).multiselect({
      message: opts.message,
      options: toOptions(opts.options),
      ...(initial !== undefined ? { initialValues: [...initial] } : {}),
      required: opts.required ?? true,
    }) as Promise<never>;
  },
  autocomplete: async (opts) =>
    (await clack()).autocomplete({
      message: opts.message,
      options: toOptions(opts.options),
      ...(opts.placeholder ? { placeholder: opts.placeholder } : {}),
    }) as Promise<never>,
  text: async (opts) =>
    (await clack()).text({
      message: opts.message,
      ...(opts.placeholder ? { placeholder: opts.placeholder } : {}),
      ...(opts.initialValue !== undefined ? { initialValue: opts.initialValue } : {}),
      ...(opts.validate ? { validate: (v: string | undefined) => opts.validate!(v ?? "") } : {}),
    }) as Promise<string | symbol>,
  password: async (opts) => (await clack()).password({ message: opts.message }) as Promise<string | symbol>,
  confirm: async (opts) =>
    (await clack()).confirm({
      message: opts.message,
      ...(opts.initialValue !== undefined ? { initialValue: opts.initialValue } : {}),
    }) as Promise<boolean | symbol>,
};

/** A scripted answerer for tests: each call takes the next answer. Running
 * out throws, naming the prompt, so an over-asking command fails loudly
 * rather than hanging. */
export interface Asked {
  kind: string;
  message: string;
  /** The values offered, for a select / autocomplete. */
  options?: string[];
  /** The value(s) marked recommended, when any were. */
  recommended?: string[];
}

export function scriptedAsk(answers: unknown[]): Ask & { asked: Asked[] } {
  const asked: Asked[] = [];
  const next = (kind: string, message: string, options?: ReadonlyArray<Choice>): never => {
    const recommended = options?.filter((o) => o.recommended).map((o) => o.value) ?? [];
    asked.push(
      options
        ? { kind, message, options: options.map((o) => o.value), ...(recommended.length > 0 ? { recommended } : {}) }
        : { kind, message },
    );
    if (answers.length === 0) throw new Error(`scriptedAsk: no answer left for ${kind} "${message}"`);
    return answers.shift() as never;
  };
  return {
    asked,
    select: async (o) => next("select", o.message, o.options),
    multiselect: async (o) => next("multiselect", o.message, o.options),
    autocomplete: async (o) => next("autocomplete", o.message, o.options),
    text: async (o) => next("text", o.message),
    password: async (o) => next("password", o.message),
    confirm: async (o) => next("confirm", o.message),
  };
}
