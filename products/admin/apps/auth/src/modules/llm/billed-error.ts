import type { TokenUsage } from "./pricing";

/**
 * A 2xx the completion contract refused (a refusal, an empty or cut-off answer) was still billed: `usage` puts
 * the spend on the meter row, so the rolling ceiling counts it. The message is the backend's code.
 */
export class BilledUpstreamError extends Error {
  readonly usage: TokenUsage;
  readonly providerCostMicroUsd?: number;
  constructor(
    message: string,
    usage: TokenUsage,
    providerCostMicroUsd?: number,
  ) {
    super(message);
    this.usage = usage;
    this.providerCostMicroUsd = providerCostMicroUsd;
    this.name = "BilledUpstreamError";
  }
}
