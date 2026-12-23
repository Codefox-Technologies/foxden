/** Imports nothing, so the kinds' union never makes an import cycle. */
export const ANALYTICS_JOB_KINDS = [
  "analytics.digest",
  "analytics.fold_months",
  "analytics.shares_end",
  "analytics.traffic_alerts",
  "analytics.geo_update",
  "results.reports_due",
  "results.report_send",
] as const;
export type AnalyticsChainKind =
  | "analytics.digest"
  | "analytics.fold_months"
  | "analytics.shares_end"
  | "analytics.traffic_alerts"
  | "analytics.geo_update"
  | "results.reports_due";
