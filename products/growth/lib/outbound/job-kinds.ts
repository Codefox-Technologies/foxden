/** A leaf file: it imports nothing, so the kinds' union never makes an import cycle. */
export const OUTBOUND_JOB_KINDS = [
  "outbound.tick",
  "outbound.send",
  "outbound.mailbox_sync",
  "outbound.sort_reply",
  "outbound.cape_sync",
  "outbound.culpeo_send",
  "outbound.ramp_daily",
  "outbound.check_daily",
  "outbound.handover",
] as const;
export type OutboundChainKind = "outbound.tick" | "outbound.mailbox_sync" | "outbound.cape_sync" | "outbound.ramp_daily" | "outbound.check_daily";
