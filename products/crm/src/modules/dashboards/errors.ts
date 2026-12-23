/**
 * On the MCP allow-list, so an agent reads the sentence as written. Dependency-free, so the spec, the
 * service and the tools can all throw it.
 */
export class DashboardError extends Error {
  constructor(
    message: string,
    /** "not_found" for an id the caller cannot see, "conflict" for a stale version. */
    readonly code?: "not_found" | "conflict" | "forbidden",
  ) {
    super(message);
  }
}

/** The one answer for an id that is private to someone else or does not exist, so neither leaks which. */
export function notVisible(id: string): DashboardError {
  return new DashboardError(`No dashboard ${id} that you can see.`, "not_found");
}
