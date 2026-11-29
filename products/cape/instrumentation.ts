/**
 * Runs once as the server starts. The app reads its environment lazily, per request, so a key .env got wrong showed
 * nothing at start and then answered every page with a 500, the reason buried in each request's stack trace (,
 * a fresh install's walk). Read once here, it is said at start, one line per key. Never thrown: a build imports
 * this with placeholder values, and the engine is what refuses to start.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const [{ parseEnv }, { envProblems, envRefusal }] = await Promise.all([import("@/lib/config/env"), import("@/lib/config/env-problems")]);
  try { parseEnv(process.env); }
  catch (error) {
    const problems = envProblems(error);
    if (problems) console.error(envRefusal(problems, "app"));
  }
}
