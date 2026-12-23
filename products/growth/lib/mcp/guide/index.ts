import type { Area } from "@/lib/areas";
import { ANALYTICS_GUIDE, ANALYTICS_LINE, ANALYTICS_TITLE } from "./analytics";
import { BLOG_GUIDE, BLOG_LINE, BLOG_TITLE } from "./blog";
import { COMPLIANCE_GUIDE, COMPLIANCE_LINE, COMPLIANCE_TITLE } from "./compliance";
import { DELIVERY_GUIDE, DELIVERY_LINE, DELIVERY_TITLE } from "./delivery";
import { LANGUAGES_GUIDE, LANGUAGES_LINE, LANGUAGES_TITLE } from "./languages";
import { EMAILS_GUIDE, EMAILS_LINE, EMAILS_TITLE } from "./emails";
import { FEEDBACK_GUIDE, FEEDBACK_LINE, FEEDBACK_TITLE } from "./feedback";
import { JOURNEYS_GUIDE, JOURNEYS_LINE, JOURNEYS_TITLE } from "./journeys";
import { LISTENING_GUIDE, LISTENING_LINE, LISTENING_TITLE } from "./listening";
import { OUTBOUND_GUIDE, OUTBOUND_LINE, OUTBOUND_TITLE } from "./outbound";
import { PAGES_GUIDE, PAGES_LINE, PAGES_TITLE } from "./pages";
import { PAID_GUIDE, PAID_LINE, PAID_TITLE } from "./paid";
import { REPORTS_GUIDE, REPORTS_LINE, REPORTS_TITLE } from "./reports";
import { PLANS_GUIDE, PLANS_LINE, PLANS_TITLE } from "./plans";
import { REVENUE_GUIDE, REVENUE_LINE, REVENUE_TITLE } from "./revenue";
import { SCORING_GUIDE, SCORING_LINE, SCORING_TITLE } from "./scoring";
import { SOCIAL_GUIDE, SOCIAL_LINE, SOCIAL_TITLE } from "./social";
import { STUDIO_GUIDE, STUDIO_LINE, STUDIO_TITLE } from "./studio";

/**
 * A client keeps only 4,096 characters of instructions, so they carry the core and one line per area; an area's whole
 * guide is answered by `get_growth_guide`.
 */
export interface AreaGuide {
  name: string;
  /** Empty while the area has no tools. */
  line: string;
  guide: string;
  title: string;
}

export const AREA_GUIDES: Readonly<Record<Area, AreaGuide>> = {
  journeys: { name: "Journeys", line: JOURNEYS_LINE, guide: JOURNEYS_GUIDE, title: JOURNEYS_TITLE },
  pages: { name: "Pages", line: PAGES_LINE, guide: PAGES_GUIDE, title: PAGES_TITLE },
  studio: { name: "Studio", line: STUDIO_LINE, guide: STUDIO_GUIDE, title: STUDIO_TITLE },
  social: { name: "Social", line: SOCIAL_LINE, guide: SOCIAL_GUIDE, title: SOCIAL_TITLE },
  feedback: { name: "Feedback", line: FEEDBACK_LINE, guide: FEEDBACK_GUIDE, title: FEEDBACK_TITLE },
  listening: { name: "Listening", line: LISTENING_LINE, guide: LISTENING_GUIDE, title: LISTENING_TITLE },
  revenue: { name: "Revenue", line: REVENUE_LINE, guide: REVENUE_GUIDE, title: REVENUE_TITLE },
  blog: { name: "Blog", line: BLOG_LINE, guide: BLOG_GUIDE, title: BLOG_TITLE },
  paid: { name: "Ads", line: PAID_LINE, guide: PAID_GUIDE, title: PAID_TITLE },
  emails: { name: "Emails", line: EMAILS_LINE, guide: EMAILS_GUIDE, title: EMAILS_TITLE },
  delivery: { name: "Delivery", line: DELIVERY_LINE, guide: DELIVERY_GUIDE, title: DELIVERY_TITLE },
  analytics: { name: "Analytics", line: ANALYTICS_LINE, guide: ANALYTICS_GUIDE, title: ANALYTICS_TITLE },
  scoring: { name: "Scoring", line: SCORING_LINE, guide: SCORING_GUIDE, title: SCORING_TITLE },
  outbound: { name: "Outreach", line: OUTBOUND_LINE, guide: OUTBOUND_GUIDE, title: OUTBOUND_TITLE },
  compliance: { name: "Compliance", line: COMPLIANCE_LINE, guide: COMPLIANCE_GUIDE, title: COMPLIANCE_TITLE },
  languages: { name: "Languages", line: LANGUAGES_LINE, guide: LANGUAGES_GUIDE, title: LANGUAGES_TITLE },
  reports: { name: "Reports", line: REPORTS_LINE, guide: REPORTS_GUIDE, title: REPORTS_TITLE },
  plans: { name: "Plans", line: PLANS_LINE, guide: PLANS_GUIDE, title: PLANS_TITLE },
};

export const GUIDE_INDEX_HEAD = "Each area has its own guide: call get_growth_guide with the area before using its tools.";

export const indexLine = (area: string, line: string): string => `- ${area}: ${line}.`;

export function guideIndex(): string {
  const lines = (Object.entries(AREA_GUIDES) as Array<[Area, AreaGuide]>).filter(([, g]) => g.line).map(([area, g]) => indexLine(area, g.line));
  if (lines.length === 0) return "";
  return ["", GUIDE_INDEX_HEAD, ...lines].join("\n");
}
