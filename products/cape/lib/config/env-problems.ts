import { ZodError } from "zod/v3";

/**
 * The environment's refusal, as an operator reads it: one line per key, `KEY: what is wrong`, instead of zod's JSON
 * dump inside a stack trace (a fresh install's first boot). Null when `error` is not the environment's.
 * Values are never printed: a key's message names the key and the rule, never what was set.
 */
export function envProblems(error: unknown): string[] | null {
  if (!(error instanceof ZodError)) return null;
  return error.issues.map(issue => `${issue.path.length ? `${issue.path.join(".")}: ` : ""}${issue.message}`);
}

/** The block both processes print when the environment refuses them. */
export function envRefusal(problems: string[], who: "engine" | "app"): string {
  return [`Cape ${who === "engine" ? "engine cannot start" : "app cannot serve a request"}: the environment is not valid.`, ...problems.map(p => `  - ${p}`),
    "Fix these in .env (deploy/preflight.sh checks it), then `docker compose up -d`."].join("\n");
}
