import type { TokenUsage } from "./pricing";

/**
 * A 2xx the completion contract refused (a refusal, an empty or cut-off
 * answer), with what the vendor billed for it. The message is the backend's
 * code, so the route's sink treats it like any other failure; `usage` is
 * there so the meter row still carries the spend and the rolling ceiling
 * counts it.
 */
export class BilledUpstreamError extends Error {
  constructor(
    message: string,
    readonly usage: TokenUsage,
    readonly providerCostMicroUsd?: number,
  ) {
    super(message);
    this.name = "BilledUpstreamError";
  }
}
