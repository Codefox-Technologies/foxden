/**
 * In-process, for inbound webhooks. Not the token bucket in `@codefox/shared/http/rate-limit`: different
 * algorithm, different refusal points.
 */
export { rateLimit } from "@codefox/shared/http/sliding-window";
