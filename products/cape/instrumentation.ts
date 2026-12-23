/**
 * The app reads its environment lazily, so a wrong key would show nothing at start and then answer every page with a 500. Read
 * once here, it is said at start. Never thrown: a build imports this with placeholder values, and the engine is what refuses to
 * start.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const [{ parseEnv }, { envProblems, envRefusal }] = await Promise.all([import("@/lib/config/env"), import("@/lib/config/env-problems")]);
  try { parseEnv(process.env); }
  catch (error) {
    const problems = envProblems(error);
    if (problems) console.error(envRefusal(problems, "app"));
    return;
  }
  if (process.env.NEXT_PHASE !== "phase-production-build") {
    const { watchDriver } = await import("@/lib/config/selection");
    await watchDriver();
  }
}
