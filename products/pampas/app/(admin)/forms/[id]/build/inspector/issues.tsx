import type { Issue } from "@codefoxai/pampas-core";

/**
 * The inspector's one way to say a field is wrong.
 *
 * Every inspector input that can be invalid takes `issueProps(id, issues)` and
 * puts `<InlineIssues inputId={id} issues={issues} />` under itself: the input
 * is marked invalid and described by the message, and the message wears the
 * suite's `fx-error`. Issues come from two places: the definition's validation
 * (`Issue`, written for developers and the API) and the inspector's own draft
 * checks (a plain sentence). `issueText` turns the first kind into a sentence a
 * person can act on, so the panel never shows "bad cover image url".
 */
export type InspectorIssue = string | Issue;

/** The slug rule every key, variable and hidden field shares, said once. */
export const SLUG_RULE = "Start with a lowercase letter, then use a to z, 0 to 9 or _.";

const URL_TEXT: Record<string, string> = {
  url_too_long: "Keep the address under 2,048 characters.",
  url_invalid: "Enter a full address, starting with https://.",
  url_scheme: "Use an https:// address.",
  url_credentials: "Leave the user name and password out of the address.",
};

const CODE_TEXT: Record<string, string> = {
  ...URL_TEXT,
  duplicate_key: "Another field already uses this key.",
  options_required: "Add at least one option.",
  matrix_shape: "Add at least one row and one column.",
  unsafe_regex: "This pattern could run too slowly on long answers. Simplify it.",
  scale_order: "The maximum must not be below the minimum.",
  redirect_piped: "Answers are never written into the address. Forward them as parameters below.",
  unknown_key: "That field no longer exists. Pick another.",
  unknown_option: "A condition compares with an option the question no longer has. Pick another option.",
  label_required: "Give this question a label before publishing.",
  key_locked: "This form has responses, so its keys are locked. Undo the change to put the key back.",
  require_not_answerable: "Statements and sections take no answer, so a rule cannot require them. Pick a question.",
};

/** Developer phrasing from the schema (zod) and core, matched on its words. */
const MESSAGE_TEXT: [RegExp, (match: RegExpMatchArray) => string][] = [
  [/must be a lowercase slug/, () => SLUG_RULE],
  [/must be between (-?[\d.]+) and (-?[\d.]+)/, (m) => `Use a number from ${m[1]} to ${m[2]}.`],
  [/^Number must be greater than or equal to (-?[\d.]+)/, (m) => `Use ${m[1]} or more.`],
  [/^Number must be less than or equal to (-?[\d.]+)/, (m) => `Use ${m[1]} or less.`],
  [/^Number must be greater than (-?[\d.]+)/, (m) => `Use a number above ${m[1]}.`],
  [/^Number must be less than (-?[\d.]+)/, (m) => `Use a number below ${m[1]}.`],
  [/^Expected integer/, () => "Use a whole number."],
  [/^String must contain at least 1 character/, () => "This cannot be empty."],
  [/^String must contain at least (\d+) character/, (m) => `Use at least ${m[1]} characters.`],
  [/^String must contain at most (\d+) character/, (m) => `Keep it to ${m[1]} characters or fewer.`],
  [/^Array must contain at most (\d+) element/, (m) => `Keep it to ${m[1]} or fewer.`],
];

function sentence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "This value is not valid.";
  const capital = trimmed[0].toUpperCase() + trimmed.slice(1);
  return /[.!?]$/.test(capital) ? capital : `${capital}.`;
}

/** What to show a person for one issue. */
export function issueText(issue: InspectorIssue): string {
  const message = typeof issue === "string" ? issue : issue.message;
  if (typeof issue !== "string" && CODE_TEXT[issue.code]) return CODE_TEXT[issue.code];
  for (const [pattern, text] of MESSAGE_TEXT) {
    const match = message.match(pattern);
    if (match) return text(match);
  }
  return sentence(message);
}

export const issuesIdFor = (inputId: string) => `${inputId}-issues`;

/** `aria-invalid` and `aria-describedby` for an input with these issues. */
export function issueProps(inputId: string, issues: readonly InspectorIssue[]) {
  const invalid = issues.length > 0;
  return {
    "aria-invalid": invalid,
    "aria-describedby": invalid ? issuesIdFor(inputId) : undefined,
  } as const;
}

/** The messages under an input, the target of its `aria-describedby`. Nothing when there are none. */
export function InlineIssues({
  inputId,
  issues,
}: {
  inputId: string;
  issues: readonly InspectorIssue[];
}) {
  // the same sentence twice (a draft check and the definition saying it again) reads once
  const texts = [...new Set(issues.map(issueText))];
  if (texts.length === 0) return null;
  return (
    <div id={issuesIdFor(inputId)} className="space-y-1" aria-live="polite">
      {texts.map((text) => (
        <p key={text} className="fx-error">{text}</p>
      ))}
    </div>
  );
}

/**
 * A number input's value, read on blur: `""` when it is empty, `null` when it
 * holds something that is not a number. The DOM reads both as `""` (a typed
 * "1e" or "-" is `validity.badInput`), and treating the second as a clear
 * would silently delete the setting the person was editing.
 */
export function readNumber(input: HTMLInputElement): number | "" | null {
  if (input.validity.badInput) return null;
  if (input.value.trim() === "") return "";
  const value = Number(input.value);
  return Number.isFinite(value) ? value : null;
}

/** A whole number from `min` to `max`, or the sentence that says why not. */
export function wholeNumberIssue(value: number | null, min: number, max?: number): string | null {
  const range = max === undefined ? `of ${min} or more` : `from ${min} to ${max}`;
  if (value === null || !Number.isInteger(value) || value < min || (max !== undefined && value > max)) {
    return `Use a whole number ${range}.`;
  }
  return null;
}
