import { Script, createContext } from "node:vm";
import type { PatternRunner } from "@codefoxai/pampas-core";

/**
 * A field's pattern runs on the server under a time limit. The safety check
 * (regexIsSafe) cannot catch every slow pattern (^a*a*a*a*a*$ has no group),
 * so each run may take RUN_MS and one submission's runs RUN_BUDGET_MS in all.
 * A run that is stopped, and every run after the budget is spent, skips the
 * pattern: the answer is not refused for it. One context and one compiled
 * script serve every run; a run is synchronous, so two never share them.
 */
const RUN_MS = 50;
const RUN_BUDGET_MS = 250;
const context = createContext({ re: /(?:)/u, s: "" });
const script = new Script("re.test(s)");

/** One per submission: the budget is that submission's. */
export function guardedPatternRunner(formId: string): PatternRunner {
  let left = RUN_BUDGET_MS;
  return (pattern, value, fieldId) => {
    if (left <= 0) return null;
    const started = performance.now();
    try {
      context.re = new RegExp(pattern, "u");
      context.s = value;
      return script.runInContext(context, { timeout: Math.min(RUN_MS, Math.ceil(left)) }) === true;
    } catch (err) {
      if ((err as { code?: unknown }).code !== "ERR_SCRIPT_EXECUTION_TIMEOUT") throw err;
      console.warn(`[pattern] stopped a field's pattern after its time limit; skipped (form ${formId}, field ${fieldId})`);
      return null;
    } finally {
      left -= performance.now() - started;
      context.s = "";
    }
  };
}
