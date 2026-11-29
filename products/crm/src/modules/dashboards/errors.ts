/**
 * A dashboard change the service will not make, in a sentence for the person
 * or agent who asked. On the MCP allow-list, so an agent reads it verbatim.
 * Dependency-free so the spec, the service and the tools can all throw it.
 */
export class DashboardError extends Error {
  constructor(
    message: string,
    /** Why: "not_found" for an id the caller cannot see, "conflict" for a stale version. */
    readonly code?: "not_found" | "conflict" | "forbidden",
  ) {
    super(message);
  }
}

/** The one answer for an id that is private to someone else or does not exist, so neither leaks which. */
export function notVisible(id: string): DashboardError {
  return new DashboardError(`No dashboard ${id} that you can see.`, "not_found");
}
