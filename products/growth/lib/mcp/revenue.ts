import type { Tool } from "./kit";
import { revenueCostTools } from "./revenue-costs";
import { revenueCreditTools } from "./revenue-credit";
import { revenueDealTools } from "./revenue-deals";
import { revenuePeopleTools } from "./revenue-people";
import { revenueResultTools } from "./revenue-results";
import { revenueSiteTools } from "./revenue-sites";
import { revenueTagTools } from "./revenue-tags";

export const revenueTools: readonly Tool[] = [...revenueSiteTools, ...revenueResultTools, ...revenueTagTools, ...revenuePeopleTools, ...revenueDealTools, ...revenueCreditTools, ...revenueCostTools];
