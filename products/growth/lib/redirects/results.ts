/**
 * Addresses that moved, each to the page that now does its job; a query asked for is kept. Kept for one release,
 * except the two marked "for good".
 */
export const RESULTS_REDIRECTS: Array<{ from: string; to: string }> = [
  { from: "/results/sharing/mails/:id", to: "/results/reports/mails/:id" },
  { from: "/results/sharing", to: "/results/reports" },
  { from: "/results/boards/:path*", to: "/results/reports" },
  { from: "/results/reports/:id/edit", to: "/results/reports/:id?edit=1" },
  { from: "/results/funnels/:path*", to: "/results/website" },
  { from: "/results/website/goals/:path*", to: "/results/website" },
  { from: "/results/website/paths", to: "/results/website" },
  { from: "/results/website/retention", to: "/results/website" },
  { from: "/results/deals/:path*", to: "/results" },
  { from: "/results/costs", to: "/results" },
  { from: "/results/emails", to: "/results" },
  { from: "/plans/new", to: "/plans" },
  { from: "/plans/numbers", to: "/plans" },
  { from: "/plans/:id/edit", to: "/plans/:id" },
  // For good: Fennec keeps this address on its people (`contacts.growth_score_url`).
  { from: "/contacts/:id/score", to: "/contacts/:id?show=points" },
  // For good: Fennec keeps this address on its timeline events (a visit, a sign-up).
  { from: "/contacts/:id/touches", to: "/contacts/:id?show=touches" },
  { from: "/contacts/:id/activity", to: "/contacts/:id" },
  { from: "/contacts/imports", to: "/contacts?import=1" },
  { from: "/companies/:path*", to: "/contacts" },
  { from: "/scores/rules", to: "/scores" },
  { from: "/segments/:id/edit", to: "/segments/:id?edit=1" },
  { from: "/studio/routines", to: "/studio" },
  // For good: a notice about a routine that paused or failed holds its address.
  { from: "/studio/routines/:id", to: "/studio?routine=:id" },
  { from: "/studio/material/:path*", to: "/studio" },
];
