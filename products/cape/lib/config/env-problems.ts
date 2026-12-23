import { ZodError } from "zod/v3";

/** One line per key, or null when `error` is not the environment's. Values are never printed. */
export function envProblems(error: unknown): string[] | null {
  if (!(error instanceof ZodError)) return null;
  return error.issues.map(issue => `${issue.path.length ? `${issue.path.join(".")}: ` : ""}${issue.message}`);
}

export function envRefusal(problems: string[], who: "engine" | "app"): string {
  return [`Cape ${who === "engine" ? "engine cannot start" : "app cannot serve a request"}: the environment is not valid.`, ...problems.map(p => `  - ${p}`),
    "Fix these in .env (deploy/preflight.sh checks it), then `docker compose up -d`."].join("\n");
}
