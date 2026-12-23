export type DomainErrorCode =
  | "not_found" | "forbidden" | "validation" | "version_conflict"
  | "field_converting" | "cycle" | "depth_exceeded" | "stage_entry_rule"
  | "required_field" | "unique_violation" | "link_target_invalid"
  | "reauth_required" | "rate_limited"
  | "stale_proposal" | "conversion_failed" | "maintenance_window_required" // Change sets
  | "review_required" | "type_busy" // Impact changed since approval; a type's gate is busy (retryable)
  | "booking_conflict" // The resource is already held for part of that slot
  | "schema_generation_changed"; // internal: the command retries

export class DomainError extends Error {
  constructor(
    readonly code: DomainErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "DomainError";
  }
}
export const isDomainError = (e: unknown): e is DomainError => e instanceof DomainError;

/** A record or board the actor may not read is `not_found`, never `forbidden`. */
export const notFound = (what = "record") => new DomainError("not_found", `That ${what} doesn't exist or you can't see it.`);
