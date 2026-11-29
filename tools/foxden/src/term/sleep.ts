/** The default wait a command injects as `deps.sleep`: one timer, always
 * deferred (a zero still waits a macrotask). A test passes its own. */
export function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}
