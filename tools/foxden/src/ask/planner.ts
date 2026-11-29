/**
 * The planner seam, and the rule planner behind it.
 *
 * A `Planner` turns what the person typed, plus the typed facts a `Situation` holds, into an `ActionPlan`: ordered
 * steps `{ action, args, reason }` over the registry (`registry.ts`). It never builds a command; the registry does,
 * after validating each step, so a planner that is wrong or hostile can only ask for something the registry
 * already offers, with arguments the registry already accepts.
 *
 * What a planner may see is deliberately small: the `Situation` (found/unknown facts: key NAMES, product ids,
 * counts, never a value) and `StepFacts`, the typed reduction of the last step's result (check ids and statuses,
 * the argv a doctor row names). It is never handed the box's prose, so a planner that is ever replaced by one that
 * asks Codefox Admin's gateway starts from typed facts only.
 *
 * The rule planner is keyword matching over the goal and a few facts. It is honest about its edges: a goal it
 * does not understand gets the next-step judgement (`judgeNext`) and a line saying what it can do without a model.
 */
import { canonicalProductId, displayWord } from "../catalog.ts";
import { judgeNext } from "../next-step.ts";
import { nextState, type Situation } from "../situation.ts";
import { quote } from "./audit.ts";
import { fixArgvProblem, type ActionId, type Args } from "./registry.ts";

export interface PlanStep {
  action: ActionId;
  args: Args;
  /** One sentence, shown beside the step. Written by the planner, never copied from a box. */
  reason: string;
}

export interface ActionPlan {
  planner: "rules";
  /** One line said before the plan when something fell back: why a model was not used. Never a box's words. */
  notice?: string;
  /** What the planner understood the goal to be, as a short word. */
  intent: string;
  steps: PlanStep[];
  /** A line said before the plan: what is understood, or why there is nothing to run. */
  say?: string;
  /** Said under the plan when more steps will follow what these find out. */
  then?: string;
  /** The exit code when the plan is empty and that is not success: 2 the goal was not understood, 3 no box to act on. */
  exit?: number;
  /** The next-step judgement as words, when there is nothing to run: shown, never run. */
  suggest?: { words: string; why: string };
}

/** One doctor or checkup row, reduced to what a planner may read. */
export interface CheckFact {
  id: string;
  status: "pass" | "warn" | "fail";
  /** The row's literal `fixCommand.argv`, already known to be safe to carry. */
  remedy?: string[];
}

/** The last step's result as typed facts. No prose from the box is in it. */
export interface StepFacts {
  action: ActionId;
  ok: boolean;
  code: number;
  checks?: CheckFact[];
}

/** A planner may be async; the rule planner is not. */
export type Planner = (goal: string, situation: Situation, lastResult?: StepFacts) => ActionPlan | Promise<ActionPlan>;

/** The rule planner's own type: synchronous. */
export type RulePlanner = (goal: string, situation: Situation, lastResult?: StepFacts) => ActionPlan;

/** How a plan names its planner: in the header, the audit file and the `--json` document. */
export function plannerLabel(plan: Pick<ActionPlan, "planner">): string {
  return plan.planner;
}

const CHECK_ID = /^[a-z0-9][a-z0-9._:-]{0,63}$/i;
const MAX_FIXES = 8;
const REMEDY_ACTION = "fix.run" as const;

/** Reduces a command's `--json` documents to the facts a planner may read. Unknown shapes give no checks. */
export function factsFrom(action: ActionId, code: number, ok: boolean, docs: readonly unknown[]): StepFacts {
  const facts: StepFacts = { action, ok, code };
  const rows = docs.flatMap((d) => (isObject(d) && Array.isArray(d.checks) ? d.checks : []));
  if (rows.length === 0) return facts;
  const checks: CheckFact[] = [];
  for (const row of rows) {
    if (!isObject(row) || typeof row.id !== "string" || !CHECK_ID.test(row.id)) continue;
    const status = row.status === "pass" || row.status === "warn" || row.status === "fail" ? row.status : null;
    if (status === null) continue;
    const check: CheckFact = { id: row.id, status };
    const argv = isObject(row.fixCommand) ? row.fixCommand.argv : undefined;
    if (argv !== undefined && fixArgvProblem(argv) === null) check.remedy = [...(argv as string[])];
    checks.push(check);
  }
  if (checks.length > 0) facts.checks = checks;
  return facts;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

type Intent = "mcp" | "fix" | "install" | "update" | "backup" | "domain" | "checkup" | "status";

const PATTERNS: ReadonlyArray<[Intent, RegExp]> = [
  ["mcp", /\bmcp\b|connect (to )?claude|claude (code|desktop)/],
  ["fix", /\b(fix|broken|repair|doctor|not working|isn'?t working|wrong|failing|failed|down)\b/],
  ["domain", /\bdomain\b/],
  ["install", /\b(install|set ?up|get started|deploy)\b/],
  ["update", /\b(update|upgrade|newer|latest version)\b/],
  ["backup", /\bback ?ups?\b|\bback (it |this |that |everything |the box )?up\b/],
  ["checkup", /\b(check ?up|healthy|health|is it ok|is everything ok)\b/],
  ["status", /\b(status|running|what'?s up)\b/],
];

/** What the rule planner can do, said when it is asked for something else. */
export const RULE_CAPABILITIES =
  'fix a box ("fix my box"), update it, back it up, install products, connect Claude (mcp), ' +
  'point it at a domain ("use domain example.com"), run a checkup or show its status';

const DOMAIN_IN = /\b((?:[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.)+[a-z]{2,63})\b/;

function intentOf(goal: string): Intent | null {
  for (const [intent, re] of PATTERNS) if (re.test(goal)) return intent;
  return null;
}

/** The one product the goal names, or undefined when it names none or several. */
function productIn(goal: string): string | undefined {
  const ids = new Set<string>();
  for (const word of goal.split(/[^a-z0-9-]+/)) {
    if (word === "") continue;
    const id = canonicalProductId(word);
    if (id !== null) ids.add(id);
  }
  return ids.size === 1 ? displayWord([...ids][0]!) : undefined;
}

const NEEDS_BOX: ReadonlySet<Intent> = new Set(["mcp", "fix", "update", "backup", "domain", "checkup", "status"]);

export const rulePlanner: RulePlanner = (goalText, sit, last) => {
  const goal = goalText.toLowerCase();
  const intent = intentOf(goal);
  const base = { planner: "rules" as const };

  // What the last step found out: the only follow-up the rules know is a doctor run's fixes, and a failure's re-look.
  if (last !== undefined) return followUp(intent, last);

  const state = nextState(sit);
  const hasBox = state.host !== null || state.localIsServer;
  const next = judgeNext(state, true);
  const suggest = { words: `foxden ${next.argv.join(" ")}`, why: next.why };

  if (intent === null) {
    // A read-only suggestion is worth running; anything else is only said.
    const mapped = next.runnable && (next.argv[0] === "checkup" || next.argv[0] === "doctor");
    const step: PlanStep[] = mapped
      ? [{ action: next.argv[0] === "checkup" ? "checkup" : "doctor", args: {}, reason: next.why }]
      : [];
    return {
      ...base,
      intent: "unknown",
      steps: step,
      say: `I did not understand "${quote(goalText, 60)}", and there is no AI key here. Without one I can only: ${RULE_CAPABILITIES}.`,
      ...(mapped ? {} : { suggest, exit: 2 }),
    };
  }

  if (NEEDS_BOX.has(intent) && !hasBox) {
    return { ...base, intent, steps: [], say: "There is no box to do that on yet.", suggest, exit: 3 };
  }
  if (NEEDS_BOX.has(intent) && state.installed === false) {
    return { ...base, intent, steps: [], say: "Nothing is installed on the box yet, so there is nothing to do that to.", suggest, exit: 3 };
  }

  const product = productIn(goal);
  const scoped: Args = product === undefined ? {} : { product };
  const on = product === undefined ? "" : ` for ${product}`;

  switch (intent) {
    case "fix":
      return {
        ...base,
        intent,
        steps: [{ action: "doctor", args: scoped, reason: `see every check${on}, with the command that fixes each failure` }],
        then: "a fix for each failing check that names a command, decided once doctor has answered",
      };
    case "update":
      return { ...base, intent, steps: [{ action: "update", args: scoped, reason: `a newer build${on}, snapshot first, health-checked after` }] };
    case "backup": {
      if (/\b(verify|check|test|restore works|restores)\b/.test(goal)) {
        return { ...base, intent, steps: [{ action: "backup.verify", args: scoped, reason: "prove the newest backup restores, changing nothing" }] };
      }
      return { ...base, intent, steps: [{ action: "backup", args: scoped, reason: `take a backup now${on}` }] };
    }
    case "install":
      return {
        ...base,
        intent,
        steps: [
          { action: "init.plan", args: scoped.product ? { products: scoped.product } : {}, reason: "plan the install and review it; nothing is written" },
          { action: "init.apply", args: scoped.product ? { products: scoped.product } : {}, reason: "install it" },
        ],
      };
    case "mcp":
      return { ...base, intent, steps: [{ action: "mcp.install", args: {}, reason: "connect the Codefox gateway to Claude Code: one sign-in for every app" }] };
    case "domain": {
      const domain = DOMAIN_IN.exec(goal)?.[1];
      if (domain === undefined) {
        return { ...base, intent, steps: [], say: 'Name the domain: "use domain example.com".', suggest, exit: 2 };
      }
      return { ...base, intent, steps: [{ action: "domain.set", args: { domain }, reason: `move every product on the box to ${domain}` }] };
    }
    case "checkup":
      return { ...base, intent, steps: [{ action: "checkup", args: scoped, reason: `one verdict on health, mail and backups${on}` }] };
    case "status":
      return { ...base, intent, steps: [{ action: "status", args: scoped, reason: `what is running and whether it is healthy${on}` }] };
  }
};

function followUp(intent: Intent | null, last: StepFacts): ActionPlan {
  const base = { planner: "rules" as const, intent: intent ?? "unknown" };
  if (!last.ok) {
    // A failure's one re-look: ask doctor what is wrong, unless doctor is what failed.
    if (last.action === "doctor" || last.action === "checkup") {
      return { ...base, steps: [], say: "That was the look I would take, and it failed; there is nothing more I can try." };
    }
    return { ...base, steps: [{ action: "doctor", args: {}, reason: "that step failed: ask doctor what is wrong now" }] };
  }
  if (intent === "fix" && last.action === "doctor") {
    const problems = (last.checks ?? []).filter((c) => c.status !== "pass");
    if (problems.length === 0) return { ...base, steps: [], say: "Doctor found nothing to fix." };
    const seen = new Set<string>();
    const steps: PlanStep[] = [];
    for (const c of problems) {
      if (c.remedy === undefined) continue;
      const key = c.remedy.join("\0");
      if (seen.has(key)) continue;
      seen.add(key);
      steps.push({ action: REMEDY_ACTION, args: { check: c.id, argv: c.remedy }, reason: `${c.status === "fail" ? "failing" : "warning"} check ${c.id}, set right by \`foxden ${c.remedy.join(" ")}\`` });
      if (steps.length === MAX_FIXES) break;
    }
    if (steps.length === 0) {
      return { ...base, steps: [], say: `Doctor found ${problems.length} to look at, and none names a command I can run for you.`, suggest: { words: "foxden doctor --fail-only", why: "each one, with its fix, in words" } };
    }
    return { ...base, steps, say: `Doctor found ${problems.length}; ${steps.length} name${steps.length === 1 ? "s" : ""} a command I can run.` };
  }
  return { ...base, steps: [] };
}
