import { Input as BrandInput } from "@/packages/brand/react/controls";

/**
 * Operator-side single-line input: the suite's `Input` (@codefox/brand
 * react/controls) with one Pampas rule on top.
 *
 * Spellcheck is off by default because almost every one of these holds an
 * identifier, not a sentence: a form name, a field key, a hex colour, a URL, a
 * redirect parameter, a day count. The browser squiggles all of them, which
 * trains the operator to ignore the squiggle everywhere else. The handful of
 * inputs that do hold respondent-facing words — a question label, a hint, a
 * page title, a scale endpoint — pass `spellCheck` explicitly. Textarea keeps
 * it on, since a textarea in this app is always prose.
 *
 * This says nothing about the form a respondent fills in: that renderer lives
 * in packages/react and uses its own `pf-input`, where spellcheck stays on.
 */
export function Input(props: React.ComponentProps<"input">) {
  return <BrandInput spellCheck={false} {...props} />;
}
