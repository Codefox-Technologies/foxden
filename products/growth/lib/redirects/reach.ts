/**
 * Addresses that moved, each to the page that now does its job; a query asked for is kept. The ones stored in
 * notices, or kept by Fennec on a person's timeline, are marked "for good".
 */
export const REACH_REDIRECTS: Array<{ from: string; to: string }> = [
  { from: "/campaigns/new", to: "/campaigns?new=1" },
  { from: "/campaigns/feeds/:path*", to: "/campaigns" },
  { from: "/campaigns/archive/:path*", to: "/campaigns?archive=1" },
  // For good: a notice about a campaign may hold any of these.
  { from: "/campaigns/:id/:page(audience|check|send|people)", to: "/campaigns/:id" },
  { from: "/journeys/new", to: "/journeys?new=1" },
  // For good: notices and the tasks made in Fennec hold a step's address, and outgoing events the people's.
  { from: "/journeys/:id/contacts", to: "/journeys/:id?people=all" },
  { from: "/journeys/:id/steps/:step", to: "/journeys/:id?step=:step" },
  { from: "/outreach/new", to: "/outreach?new=1" },
  { from: "/outreach/today", to: "/outreach#by-hand" },
  // For good: Fennec keeps these on a person's timeline.
  { from: "/outreach/prospects/:path*", to: "/outreach" },
  { from: "/outreach/:id/people", to: "/outreach/:id" },
  { from: "/posts/:page(import|saved|templates)/:path*", to: "/posts" },
  { from: "/social/accounts/choose", to: "/social/accounts?choose=pages" },
  { from: "/social/accounts/service", to: "/social/accounts?through=service" },
  { from: "/social/accounts/:id", to: "/social/accounts" },
  { from: "/ads/new", to: "/ads?new=audience" },
  { from: "/ads/conversions/new", to: "/ads?new=conversion" },
  { from: "/ads/conversions", to: "/ads" },
  { from: "/ads/spend", to: "/results" },
  { from: "/ads/accounts/choose", to: "/ads?choose=1" },
  // For good: a notice about an account holds this address.
  { from: "/ads/accounts", to: "/ads#accounts" },
  { from: "/listening/mentions/export", to: "/inbox/export" },
  { from: "/listening/mentions/:path*", to: "/inbox?status=heard" },
  { from: "/listening/watch/new", to: "/listening?watch=new" },
  { from: "/listening/watch/:id", to: "/listening?watch=:id" },
  { from: "/listening/:page(watch|sources|alerts|pages)/:path*", to: "/listening" },
  // For good: every notice about a message in the inbox opens it by this address.
  { from: "/inbox/:id((?!export$).*)", to: "/inbox?open=:id" },
];
