/**
 * Ask's evaluation (phase 4; lib/ask/eval.ts says what it checks): a fixture library, in an organisation of its own,
 * run through the model this environment is configured for, ten questions asked as one person.
 *
 *   node --import tsx scripts/ask-eval.ts
 *
 * Fails when any citation is outside the readable set (structural: one is enough), or when the expected page is cited
 * for fewer than 8 of the 10 questions. Prints each question, what it cited and why it passed or not.
 *
 * Everything comes from the environment, as Library's own (lib/config/env.ts):
 *   DATABASE_URL                   a database named for tests (`..._test`), migrated (`npm run db:test` prints one).
 *                                  The fixture is written into it, as a new organisation each run.
 *   the AI:
 *     CODEFOX_AUTH_ORIGIN +        Foxden Admin's gateway, by tier, as Library calls it (Admin holds this secret as
 *     CODEFOX_AUTH_FEED_SECRET     FEED_SECRET_LIBRARY, and its own provider key and models)
 *   BASE_URL, APP_SECRET           as the app's; defaulted here when unset, since nothing is served
 */
import { randomBytes } from "node:crypto";

// Before anything reads the environment (env() parses once): nothing is served, so a placeholder origin and secret do.
process.env.BASE_URL ??= "http://127.0.0.1:3480";
process.env.APP_SECRET ??= randomBytes(32).toString("hex");

const red = (s: string) => `\x1b[31m${s}\x1b[0m`;
const green = (s: string) => `\x1b[32m${s}\x1b[0m`;

async function main(): Promise<void> {
  const { parseEnv } = await import("@/lib/config/env");
  const { aiStatus } = await import("@/lib/ai/status");
  const { getDb } = await import("@/lib/db/client");
  const { EVAL_PASS, runAskEval, seedEvalLibrary } = await import("@/lib/ask/eval");
  const name = new URL(process.env.DATABASE_URL ?? "postgres://x/").pathname.replace(/^\//, "");
  if (!/(^|_)test($|_)/i.test(name)) {
    console.log(`${red("FAIL")}  DATABASE_URL must be a database named for tests (it gets a new organisation each run); it is "${name || "unset"}"`);
    process.exitCode = 1;
    return;
  }
  // As many asks a minute as the evaluation makes: the operator's per-person rate is not what is measured.
  const env = parseEnv({ ...process.env, LIBRARY_ASK_PER_MINUTE: "60" });
  const ai = aiStatus(env);
  if (ai.mode === "off") {
    console.log(`${red("FAIL")}  AI is off: ${ai.offWords}`);
    process.exitCode = 1;
    return;
  }
  console.log(`Ask's evaluation, through Foxden Admin's gateway (${ai.gateway})\n`);
  const lib = await seedEvalLibrary(getDb());
  const report = await runAskEval(getDb(), lib, { env });
  for (const o of report.outcomes) {
    const mark = o.expectedCited ? green("ok  ") : red("MISS");
    console.log(`${mark}  ${o.question}`);
    if (o.type !== "answer") console.log(`      no answer (${o.type}): ${o.message ?? ""}`);
    for (const c of o.cited) console.log(`      cites ${c.title}`);
  }
  for (const s of report.structural) console.log(`${red("FAIL")}  structural: ${s}`);
  console.log(
    `\nStructural: ${report.structural.length ? red(`${report.structural.length} citation(s) outside the readable set`) : green("every citation inside the readable set")}. ` +
      `Quality: the expected page cited for ${report.hits} of ${report.total} (at least ${EVAL_PASS} to pass).`,
  );
  console.log(report.ok ? green("Passed.") : red("Failed."));
  if (!report.ok) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(`${red("FAIL")}  ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  })
  .finally(async () => (await import("@/lib/db/client")).closeDb());
