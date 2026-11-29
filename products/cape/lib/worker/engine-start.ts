/**
 * `npm run engine`: the engine, after the one check that belongs to the box rather than to the engine (review F2 I6).
 * In production, STORAGE_DIR must be the recordings volume (its sentinel present, writable by Cape's uid); an engine
 * that started on an unmounted mountpoint would import every recording onto the root disk, or fail to write them,
 * and say nothing. Refused here, the container restart-loops with the reason in its log, and the gate never passes.
 *
 * The environment is read first: a key.env got wrong is refused one line per key, with what to do,
 * rather than as zod's JSON inside an unhandled rejection's stack trace.
 */
import { env } from "@/lib/config/env";
import { envProblems, envRefusal } from "@/lib/config/env-problems";
import { refusalHint } from "@/lib/engine/refusal-hints";
import { storageVolumeProblem } from "./storage";

void (async () => {
  try { env(); }
  catch (error) {
    const problems = envProblems(error);
    if (!problems) throw error;
    console.error(envRefusal(problems, "engine"));
    process.exit(1);
  }
  if (process.env.NODE_ENV === "production") {
    const problem = await storageVolumeProblem(env().STORAGE_DIR);
    if (problem) {
      console.error(`Cape engine worker refused startup or lost authority: ${problem} (${env().STORAGE_DIR})`);
      console.error(`  To fix: ${refusalHint(problem)}`);
      process.exit(1);
    }
  }
  await import("@/lib/engine/main");
})();
