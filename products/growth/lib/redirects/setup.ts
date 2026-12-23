/**
 * Addresses that moved, each to the page that now does its job; a query asked for is kept. The ones stored in notices
 * are marked "for good".
 */
export const SETUP_REDIRECTS: Array<{ from: string; to: string }> = [
  // For good: a notice about a survey, a referral, an erasure or a domain may hold any of these.
  { from: "/surveys/:path*", to: "/reviews" },
  { from: "/referrals/:path*", to: "/reviews" },
  { from: "/sites/:id/surveys/:path*", to: "/sites/:id" },
  { from: "/settings/compliance/people/:ref", to: "/settings/privacy/:ref" },
  { from: "/settings/compliance/record", to: "/settings/activity?show=privacy" },
  { from: "/settings/compliance/:path*", to: "/settings/privacy" },
  { from: "/settings/assistants", to: "/settings/privacy" },
  { from: "/settings/ads", to: "/settings/privacy" },
  { from: "/settings/destinations/events", to: "/settings/connections" },
  { from: "/settings/destinations/:path*", to: "/settings/connections/:path*" },
  // Settings opens on Sending; what Account and Company held is there or, while Foxden Admin is connected, in Admin.
  { from: "/settings", to: "/settings/sending" },
  { from: "/settings/account", to: "/settings/sending" },
  { from: "/settings/company", to: "/settings/sending#company" },
  { from: "/settings/services", to: "/settings/connections" },
  { from: "/settings/social-networks", to: "/settings/connections" },
  { from: "/settings/ad-platforms", to: "/settings/connections" },
  { from: "/settings/fennec", to: "/settings/connections" },
  { from: "/settings/email/services/new", to: "/settings/sending" },
  { from: "/settings/email/services/:id", to: "/settings/sending/services/:id" },
  { from: "/settings/email/:path*", to: "/settings/sending" },
  { from: "/settings/sending/senders/:path*", to: "/settings/sending" },
  { from: "/settings/languages", to: "/settings/studio" },
  { from: "/settings/post-feeds", to: "/settings/studio" },
  { from: "/settings/results", to: "/settings/tracking" },
  { from: "/settings/domains", to: "/settings/tracking" },
  { from: "/settings/outreach/rules", to: "/settings/outreach" },
  { from: "/settings/outreach/mailboxes/new", to: "/settings/outreach" },
  { from: "/guides/:id/requests", to: "/guides/:id?show=requests" },
  { from: "/forms/:id/signups", to: "/forms/:id" },
  { from: "/blog/:id/preview", to: "/blog/:id" },
  { from: "/pages/:id/preview", to: "/pages/:id" },
  // An address asked for as `?address=` is kept.
  { from: "/pages/menu", to: "/pages?menu=1" },
  { from: "/pages/menu/:address", to: "/pages?menu=1&address=:address" },
  // For one release: bookmarks.
  { from: "/guides/new", to: "/guides" },
  { from: "/guides/:id/share", to: "/guides/:id" },
  { from: "/forms/:id/share", to: "/forms/:id" },
  { from: "/blog/categories", to: "/blog/settings" },
];
