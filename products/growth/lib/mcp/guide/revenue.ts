import { HEAD } from "@/lib/brand/head";
/** The line is at most 100 characters; the guide at most 1,500, starting with the area's name and a colon. */
export const REVENUE_LINE = "website visits, where customers came from, revenue by channel and deal";
export const REVENUE_GUIDE =
  "Revenue: get_revenue is what marketing earned in a period: won deals from Fennec, brought or helped by touches (remembered " +
  "visits, email clicks, sign-ups), split by channel, source, campaign or piece (by) against what was spent (list_costs, " +
  "add_cost); list_won_deals gives each deal with its path. Credit is a model, not a fact: " +
  "say so with every figure. Revenue is a manager's by default (set_results_rules opens it). get_contact_touches reads a person's " +
  "touches; stop_contact_visits records their request to stop connecting visits, never held. list_channels and preview_channels " +
  "before set_channels; read_fennec_deals reads Fennec's deals now. get_website_results gives visits, pages and sign-ups by " +
  `source. list_tracked_sites and get_tracked_site show the sites ${HEAD.name} counts on (off, count, or remember), each host ` +
  "only where a live site on On your site lists it (on_your_site.missing names the rest, for update_site); " +
  "a tool's raise there (a site live, a mode up, a host, set_tracking_rules raises) waits for a person while the hold is on, a " +
  "lowering applies at once. get_tracking_rules says who is asked first, by time zone. get_privacy_words gives words for the " +
  "privacy notice, which the company adapts and answers for. " +
  "Tag a link with a campaign from list_campaign_names.";
export const REVENUE_TITLE = "website visits and what marketing earned";
