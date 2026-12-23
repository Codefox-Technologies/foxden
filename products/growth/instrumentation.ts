/**
 * In a practice install the practice guard holds the server before it answers a request; anywhere else
 * this does nothing.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { bootPracticeGuard } = await import("./lib/practice-guard/guard");
  bootPracticeGuard();
}
