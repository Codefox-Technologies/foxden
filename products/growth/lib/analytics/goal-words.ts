import { HEAD } from "@/lib/brand/head";

export const GOAL_REFUSE = {
  name: "A goal's name is 1 to 80 characters.",
  kind: "Say when the goal is reached: event (an action), page or signup.",
  site: (id: string) => `There is no tracked site ${id}. list_tracked_sites names each one.`,
  event: "Name the action as the site sends it, 1 to 60 characters (list_site_events).",
  prop: "A property is a key (a to z, 0 to 9 and _, at most 40) and a value of at most 100 characters.",
  path: "A page goal's path starts with /, is at most 300 characters, and has * only at its end.",
  form: (id: string) => `There is no form ${id}. list_forms names each one.`,
  value: "A goal is worth nothing, a fixed amount from 0 to a billion in a real three-letter currency, or the action's value.",
  eventValue: "Only an action goal is worth the value its action carries.",
  tooMany: "There are 50 live goals already: archive one first.",
  notFound: (id: string) => `There is no live goal ${id}. list_goals names each one.`,
} as const;

export const GOAL_WORDS = {
  noEvents: "No action in this period. Mark buttons on your site, or call SiteSignup.event, and they appear here.",
  eventsOff: "Turn on named actions on your site's page to count what visitors do.",
  notes: [
    "Reached counts every matching action or page view (or sign-up); one person can reach a goal twice.",
    "The conversion rate is the visitors who reached it over all visitors, each day's visitors told apart by that day's code; per 100 visits is reached over visits.",
    `Goal value is what you set or what your site reported, never won deals: those are on Results, from Fennec (${HEAD.name} adds no currencies together).`,
    "Remembered visits are the visits of browsers that were remembered; a remembered visit counts once however often it reached the goal.",
  ],
} as const;
