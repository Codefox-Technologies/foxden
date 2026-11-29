/**
 * Small in-process sliding-window rate limiter for inbound webhooks. The
 * algorithm is the suite's (`@codefox/shared/http/sliding-window`, which Pulse's
 * API uses too); which routes it guards and at what limits stay Fennec's.
 * Not the token bucket in `@codefox/shared/http/rate-limit`: different
 * algorithm, different refusal points.
 */
export { rateLimit } from "@codefox/shared/http/sliding-window";
