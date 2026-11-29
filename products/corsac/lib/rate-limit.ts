/** Thrown by rate-limited services; routes map it to HTTP 429. */
export class RateLimitedError extends Error {}
