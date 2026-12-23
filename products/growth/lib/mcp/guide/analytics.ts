import { HEAD } from "@/lib/brand/head";

/**
 * The line is at most 100 characters; the guide at most 1,500, starting "Analytics: ", and names only tools that
 * exist.
 */
export const ANALYTICS_LINE = "goals and actions, shared Results links and Results by email";
export const ANALYTICS_GUIDE =
  "Analytics: get_website_results (any period, compared, filtered) gives visitors, visits, page views, bounce rate, visit length and countries; " +
  "get_website_breakdown splits it (source, page, entry, exit, action, device, country, next page); get_right_now is the last minutes; add_results_note marks the chart. " +
  "Visitors are a daily estimate (a code from address and browser, its salt deleted daily): one person on three days is three. " +
  `views_only (update_tracked_site; set_results_rules for ${HEAD.name}'s pages and blog) counts arrivals and no visitors. ` +
  "Countries come from DB-IP's monthly file; credit IP Geolocation by DB-IP wherever one shows. " +
  "update_tracked_site's collect switches actions and time on page. " +
  "add_goal makes an action, a page or a sign-up a goal; goal value is never won revenue. " +
  "create_results_share (a read-only page for anyone with the link) and create_results_report (figures by email) wait under the hold, as does showing or sending more; revoke_results_share and pause_results_report never wait; only a person resumes a mail. " +
  "Turning views_only, no_countries or devices_after_yes off, regions or a collect switch on is a raise: under the hold it waits for a person.";
export const ANALYTICS_TITLE = "website visitors and countries";
