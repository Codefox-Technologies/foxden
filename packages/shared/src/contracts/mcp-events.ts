import { boundedArray } from "../validation/bounded-array-v4.ts";
/**
 * MCP call events (product → admin `/api/mcp/events`, idempotent by (app, requestId))
 * and directives (admin → product, polled). Events carry no arguments, return values
 * or transcript — pinned by an information_schema test on the receiver.
 * Auth is the access feed's HMAC rail ({@link ./feed-client.ts}); no new scheme.
 */

import { z } from "zod/v4";
import { appIdSchema, type AppId } from "./events.ts";

/** Same bump rule as `CONTRACT_VERSION`: receivers accept current and previous. */
export const MCP_EVENT_VERSION = 1 as const;

/** `refused` is a control-plane outcome (key/tool disabled, limit), surfaced separately from `failed`. */
export const mcpCallStatus = z.enum(["succeeded", "failed", "refused"]);
export type McpCallStatus = z.infer<typeof mcpCallStatus>;

/**
 * One MCP tool call. `keyRef` and `identityRef` are product-local and opaque to
 * admin (identityRef unhashed on purpose; owner-only view). No `orgId`: most
 * producers can't fill it. Byte counts are size metrics, never content.
 */
export const mcpCallEventSchema = z.object({
  v: z.literal(MCP_EVENT_VERSION),
  app: appIdSchema,
  /** Unique per app; the receiver's unique index is (app, requestId). */
  requestId: z.string().min(1).max(128),
  keyRef: z.string().min(1).max(64),
  identityRef: z.string().min(1).max(128),
  tool: z.string().min(1).max(120),
  status: mcpCallStatus,
  /** snake_case code, never free text or a provider body excerpt. */
  errorCode: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/).nullable(),
  bytesIn: z.number().int().min(0).max(10_000_000),
  bytesOut: z.number().int().min(0).max(10_000_000),
  /** Producer's clock; `finishedAt` before `startedAt` is a validation failure. */
  startedAt: z.string().datetime(),
  finishedAt: z.string().datetime(),
});
export type McpCallEvent = z.infer<typeof mcpCallEventSchema>;

/** Same ceiling as the access-feed page size. */
export const MAX_EVENTS_PER_BATCH = 500;

export const mcpEventBatchSchema = z.object({
  v: z.literal(MCP_EVENT_VERSION),
  events: boundedArray(mcpCallEventSchema, MAX_EVENTS_PER_BATCH, 1),
});
export type McpEventBatch = z.infer<typeof mcpEventBatchSchema>;

/**
 * Desired-state deltas, each idempotent. Disable is softer than revoke (token stays
 * valid, calls refused). `cursor` is monotonic across the whole stream; highest wins.
 */
export const mcpDirectiveSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("key.disable"),
    cursor: z.string().regex(/^\d{20}$/),
    app: appIdSchema,
    keyRef: z.string().min(1).max(64),
    reason: z.string().max(200).optional(),
  }),
  z.object({
    kind: z.literal("key.enable"),
    cursor: z.string().regex(/^\d{20}$/),
    app: appIdSchema,
    keyRef: z.string().min(1).max(64),
  }),
  z.object({
    kind: z.literal("identity.disable"),
    cursor: z.string().regex(/^\d{20}$/),
    app: appIdSchema,
    identityRef: z.string().min(1).max(128),
    reason: z.string().max(200).optional(),
  }),
  z.object({
    kind: z.literal("identity.enable"),
    cursor: z.string().regex(/^\d{20}$/),
    app: appIdSchema,
    identityRef: z.string().min(1).max(128),
  }),
  z.object({
    kind: z.literal("tool.disable"),
    cursor: z.string().regex(/^\d{20}$/),
    app: appIdSchema,
    tool: z.string().min(1).max(120),
    reason: z.string().max(200).optional(),
  }),
  z.object({
    kind: z.literal("tool.enable"),
    cursor: z.string().regex(/^\d{20}$/),
    app: appIdSchema,
    tool: z.string().min(1).max(120),
  }),
  z.object({
    kind: z.literal("app.limit.set"),
    cursor: z.string().regex(/^\d{20}$/),
    app: appIdSchema,
    tool: z.string().min(1).max(120),
    /** `null` unsets the ceiling. */
    callsPerDay: z.number().int().min(1).max(1_000_000).nullable(),
  }),
]);
export type McpDirective = z.infer<typeof mcpDirectiveSchema>;

export const mcpDirectivePageSchema = z.object({
  v: z.literal(MCP_EVENT_VERSION),
  directives: z.array(mcpDirectiveSchema),
  /** Send as `?since=` next poll; same shape as the access feed's `RevocationCursor`. */
  nextCursor: z.string().regex(/^\d{20}$/),
});
export type McpDirectivePage = z.infer<typeof mcpDirectivePageSchema>;

/** Must match the access feed's `REVOCATION_CURSOR_START` shape. */
export const MCP_DIRECTIVE_CURSOR_START = "00000000000000000000";

export const MCP_DIRECTIVE_POLL_INTERVAL_MS = 60_000;

export function directiveExhaustive(_: never): never {
  throw new Error("unreachable directive kind");
}

export type { AppId };
