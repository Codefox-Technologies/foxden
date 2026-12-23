/** A leaf file: it imports nothing, so the kinds' union never makes an import cycle. */
export const REVENUE_JOB_KINDS = ["revenue.visits_close", "revenue.deals_read", "revenue.credit", "revenue.credit_all", "revenue.report_touches", "revenue.site_health"] as const;
export type RevenueChainKind = "revenue.visits_close" | "revenue.deals_read" | "revenue.credit" | "revenue.credit_all" | "revenue.report_touches" | "revenue.site_health";
