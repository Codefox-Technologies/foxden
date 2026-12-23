/**
 * Says which way AI goes on this box, and names, by key and never by value, any retired AI key it still
 * holds. A box whose environment does not parse is refused by the first request, not here.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  try {
    const { aiBootWarnings, aiStateLines } = await import("@/lib/ai/mode");
    for (const line of aiStateLines()) console.info(`[ai] ${line}`);
    for (const warning of aiBootWarnings()) console.warn(`[env] ${warning}`);
  } catch {
    // Nothing here may take the server down: a build, or an environment the first request will refuse by name.
  }
}
