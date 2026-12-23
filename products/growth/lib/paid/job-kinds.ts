/** A leaf file: it imports nothing, so the kinds' union never makes an import cycle. */
export const PAID_JOB_KINDS = ["paid.tick", "paid.audience_sync", "paid.audience_remove_people", "paid.audience_remove", "paid.conversions_collect", "paid.conversions_send", "paid.spend_read", "paid.account_check", "paid.spend_costs"] as const;
export type PaidChainKind = "paid.tick";
