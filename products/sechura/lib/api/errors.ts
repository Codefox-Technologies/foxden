import { problem } from "@codefox/shared/http/problems.ts";
import { logError } from "@/lib/ops/log";
import { isDomainError, type DomainErrorCode } from "@/lib/core/errors";
import { pgCode } from "@/lib/db/tx";
import { MaintenanceError } from "@/lib/ops/fence";

/**
 * One fixed sentence with no details, whether the thing is missing or merely unreadable, so the two answer
 * byte-identically. Every other domain error is only reachable once the record was readable, so its
 * message is safe to pass through.
 */
export const NOT_FOUND_TEXT = "Not found: it does not exist, or this credential cannot see it.";

/** Errors raised by the API layer itself (not domain rules). */
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: Record<string, unknown>) {
    super(message);
    this.name = "ApiError";
  }
}

const STATUS: Record<DomainErrorCode, number> = {
  not_found: 404,
  forbidden: 403,
  validation: 422,
  version_conflict: 409,
  field_converting: 409,
  cycle: 422,
  depth_exceeded: 422,
  stage_entry_rule: 422,
  required_field: 422,
  unique_violation: 409,
  link_target_invalid: 422,
  reauth_required: 403,
  rate_limited: 429,
  schema_generation_changed: 503,
  stale_proposal: 409,
  conversion_failed: 422,
  maintenance_window_required: 409,
  review_required: 409,
  type_busy: 503,
  booking_conflict: 409,
};

export interface WireError { status: number; code: string; message: string; details?: Record<string, unknown> }

/** Unknown errors are logged and answered generically. */
export function wireError(e: unknown): WireError {
  if (isDomainError(e)) {
    if (e.code === "not_found") return { status: 404, code: "not_found", message: NOT_FOUND_TEXT };
    return { status: STATUS[e.code] ?? 400, code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) };
  }
  if (e instanceof ApiError) {
    if (e.code === "not_found") return { status: 404, code: "not_found", message: NOT_FOUND_TEXT };
    return { status: e.status, code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) };
  }
  // Maintenance: nothing was committed; the sender retries.
  if (e instanceof MaintenanceError) return { status: 503, code: e.code, message: e.message };
  // statement_timeout: the query was too expensive, not broken.
  if (pgCode(e) === "57014")
    return { status: 503, code: "timeout", message: "That query took too long. Narrow the filter or search and try again." };
  logError("work api: unexpected error", e);
  return { status: 500, code: "internal", message: "Something went wrong on our side. Try again." };
}

const TITLES: Record<number, string> = {
  400: "Bad request", 401: "Unauthorized", 403: "Forbidden", 404: "Not found", 409: "Conflict",
  413: "Payload too large", 415: "Unsupported media type", 422: "Unprocessable content", 429: "Too many requests",
  500: "Internal error", 501: "Not implemented", 503: "Service unavailable",
};

export function problemOf(w: WireError, headers: Record<string, string> = {}): Response {
  return problem(w.status, TITLES[w.status] ?? "Error", w.message, headers, { code: w.code, ...(w.details ? { details: w.details } : {}) });
}
