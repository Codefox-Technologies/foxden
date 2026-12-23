/**
 * The areas of Growth. An area never edits another area's lines or a shared registry: it fills its own modules, which
 * every registry already names once: tables `lib/db/schema/<area>.ts`, migrations in its own range
 * (`./migrations.ts`), jobs `lib/<area>/job-kinds.ts` and `jobs.ts`, tools `lib/mcp/<area>.ts` with their guide and
 * parity entries, activity words `lib/audit/words/<area>.ts`, demo data `scripts/seed/<area>.ts`.
 * Client-safe: it imports nothing.
 */
export const AREAS = ["journeys", "pages", "studio", "social", "feedback", "listening", "revenue", "blog", "paid", "emails", "delivery", "analytics", "scoring", "outbound", "compliance", "languages", "reports", "plans"] as const;
export type Area = (typeof AREAS)[number];
export const ROUND_AREAS = ["listening", "revenue", "blog", "paid"] as const satisfies readonly Area[];
export type RoundArea = (typeof ROUND_AREAS)[number];
export const ROUND_A_AREAS = ["emails", "delivery"] as const satisfies readonly Area[];
export type RoundAArea = (typeof ROUND_A_AREAS)[number];
export const ROUND_B_AREAS = ["analytics", "scoring", "outbound", "compliance"] as const satisfies readonly Area[];
export type RoundBArea = (typeof ROUND_B_AREAS)[number];
export const ROUND_C_AREAS = ["languages", "reports"] as const satisfies readonly Area[];
