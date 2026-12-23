/**
 * In production STORAGE_DIR must be the mounted recordings volume: on an unmounted mountpoint every recording would
 * go to the root disk, and say nothing. Refused here, the deploy gate never passes.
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
