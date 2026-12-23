import { HEADLINE_SOURCES, sourceHours } from "./source-policy";
import { inArray, type SQL } from "drizzle-orm";
import { mentions } from "@/lib/db/schema";

/**
 * Only the news and a feed, decided by the source. Anything else's title is the author's own words (a Reddit link
 * post's above all) and goes with them.
 */
export { HEADLINE_SOURCES };
export const headlineStays = (source: string): boolean => (HEADLINE_SOURCES as readonly string[]).includes(source);
/** Such words are never copied out (an alert, an export, a quote). */
export const termsBound = (m: { source: string; network: string | null }, sourceKeepHours: number | null): boolean =>
  sourceHours(m.source, sourceKeepHours) !== null || (m.source === "own" && m.network === "linkedin");

export const headlineStaysSql = (): SQL => inArray(mentions.source, HEADLINE_SOURCES);
