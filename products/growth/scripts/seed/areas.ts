import type { Area } from "@/lib/areas";
import type { SeedCtx } from "./ctx";
import { seedFeedback, seedFeedbackLate } from "./feedback";
import { seedJourneys } from "./journeys";
import { seedPages } from "./pages";
import { seedSocial, seedSocialLate } from "./social";
import { seedStudio } from "./studio";
import { seedListening } from "./listening";
import { seedRevenue } from "./revenue";
import { seedBlog } from "./blog";
import { seedPaid } from "./paid";
import { seedEmails } from "./emails";
import { seedDelivery } from "./delivery";
import { seedLanguages } from "./languages";
import { seedJourneysLate } from "./journeys";
import { seedAnalytics } from "./analytics";
import { seedScoring } from "./scoring";
import { seedOutbound } from "./outbound";
import { seedCompliance, seedComplianceLate } from "./compliance";
import { seedOutgoingEvents } from "./outgoing-events";
import { seedReports } from "./reports";
import { seedPlans } from "./plans";

/**
 * The order matters: an area may rely on release 1 and on the areas before it here. They run after
 * release 1's campaigns, form and waiting asks, and before the dates are moved back and the counts are
 * taken. Revenue reads every other area's touches, outbound reads listening, scoring, journeys, delivery
 * and revenue, languages comes before compliance, reports after them all, and plans last.
 */
export const SEED_ORDER: readonly Area[] = ["pages", "journeys", "feedback", "studio", "social", "listening", "blog", "paid", "revenue", "emails", "delivery", "analytics", "scoring", "outbound", "languages", "compliance", "reports", "plans"];

export const AREA_SEEDS: Readonly<Record<Area, (ctx: SeedCtx) => Promise<void>>> = {
  journeys: seedJourneys,
  pages: seedPages,
  studio: seedStudio,
  social: seedSocial,
  feedback: seedFeedback,
  listening: seedListening,
  revenue: seedRevenue,
  blog: seedBlog,
  paid: seedPaid,
  emails: seedEmails,
  delivery: seedDelivery,
  analytics: seedAnalytics,
  scoring: seedScoring,
  outbound: seedOutbound,
  compliance: seedCompliance,
  languages: seedLanguages,
  reports: seedReports,
  plans: seedPlans,
};

/**
 * Parts that read what areas after theirs in `SEED_ORDER` made, run once every area has seeded, in this
 * order.
 */
export const LATE_SEEDS: ReadonlyArray<(ctx: SeedCtx) => Promise<void>> = [seedJourneysLate, seedSocialLate];

/**
 * After the late parts above, in this order: outgoing events choose events on the destinations every
 * area made; compliance applies a preset to all of it; then analytics works out retention over every
 * area's visits and sign-ups.
 */
export const ROUND_B_LATE_SEEDS: ReadonlyArray<(ctx: SeedCtx) => Promise<void>> = [seedOutgoingEvents, seedFeedbackLate, seedComplianceLate];

export async function seedAreas(ctx: SeedCtx): Promise<void> {
  for (const area of SEED_ORDER) await AREA_SEEDS[area](ctx);
  for (const late of [...LATE_SEEDS, ...ROUND_B_LATE_SEEDS]) await late(ctx);
}
