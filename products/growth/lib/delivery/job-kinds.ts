/** Imports nothing, so the kinds' union never makes an import cycle. */
export const DELIVERY_JOB_KINDS = ["delivery.services_check", "delivery.mailbox_read", "delivery.practice_reports"] as const;
export type DeliveryChainKind = "delivery.services_check" | "delivery.mailbox_read" | "delivery.practice_reports";
