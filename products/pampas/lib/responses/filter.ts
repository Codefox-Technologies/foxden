import { createHash } from "node:crypto";
import { and, eq, inArray, isNotNull, isNull, type SQL } from "drizzle-orm";
import { responses } from "@/lib/db/schema";

/**
 * The one description of "which responses are we looking at". Summary, the
 * responses list and every AI feature share it so that an AI artifact's
 * filterHash means the same thing as the rows on screen.
 *
 * The export builds on the same conditions through lib/responses/list-query.ts; unfiltered it carries the list's
 * "All" view (test rows marked in a test_mode column, suspected spam included, deleted rows out).
 */
export interface ResponseFilter {
  filter: "all" | "spam" | "deleted";
  verified?: "yes" | "no";
  recipientId?: string;
}

export const DEFAULT_RESPONSE_FILTER: ResponseFilter = { filter: "all" };

/**
 * Extracted verbatim from lib/responses/admin.ts so the list keeps behaving
 * exactly as it did. `testMode` is a separate argument rather than part of the
 * filter because it is not a user choice: it is the form's own immutable
 * setting (ruling 5).
 */
export function responseFilterConditions(
  formId: string,
  f: ResponseFilter,
  opts: { testMode?: boolean } = {},
): SQL[] {
  const conditions: SQL[] = [
    eq(responses.formId, formId),
    inArray(responses.status, ["submitted", "edited"]),
    f.filter === "deleted" ? isNotNull(responses.deletedAt) : isNull(responses.deletedAt),
  ];
  if (f.filter === "spam") conditions.push(eq(responses.suspectedSpam, true));
  if (f.verified === "yes") conditions.push(isNotNull(responses.verifiedEmail));
  if (f.verified === "no") conditions.push(isNull(responses.verifiedEmail));
  if (f.recipientId !== undefined) conditions.push(eq(responses.recipientId, f.recipientId));
  if (opts.testMode !== undefined) conditions.push(eq(responses.testMode, opts.testMode));
  return conditions;
}

export function responseFilterWhere(formId: string, f: ResponseFilter, opts: { testMode?: boolean } = {}) {
  return and(...responseFilterConditions(formId, f, opts));
}

/** Canonical, so an equivalent filter always keys the same cached artifact. */
export function filterHash(f: ResponseFilter): string {
  const canonical = JSON.stringify([f.filter, f.verified ?? null, f.recipientId ?? null]);
  return createHash("sha256").update(canonical).digest("hex").slice(0, 32);
}
