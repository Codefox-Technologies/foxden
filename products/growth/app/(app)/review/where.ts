import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { replies } from "@/lib/db/schema";
import type { OutwardKind } from "@/lib/outward/types";

/** An ask's own page, from its kind and id: where a review address leads when it is opened as a page. */
export function askPage(kind: string, id: string): string | null {
  const pages: Readonly<Record<OutwardKind, string>> = {
    campaign: "/campaigns",
    post: "/posts",
    form: "/forms",
    page: "/pages",
    short_link: "/links",
    journey: "/journeys",
    blog_post: "/blog",
    guide: "/guides",
    site: "/sites",
    reply: "/inbox",
    ad_audience: "/ads",
    ad_conversion: "/ads#conversions",
    site_tracking: "/settings/tracking",
    archive_entry: "/campaigns",
    // Round B's (its foundation): each area changes only its own lines, here and below.
    results_share: "/results/reports",
    results_report: "/results/reports/mails",
    score_rules: "/scores",
    sequence: "/outreach",
    outreach_reply: "/inbox",
    person_erase: "/settings/privacy",
  };
  const base = pages[kind as OutwardKind];
  if (!base) return null;

  // Round B's (its foundation): each area writes only its own lines here.
  // Analytics: a shared link's ask is its row on Reports; a results mail's, the mail's own page.
  if (kind === "results_share") return `${base}#${encodeURIComponent(id)}`;

  // Scoring: the rules' ask is the rules page itself, whatever draft it names.
  if (kind === "score_rules") return base;

  // Outbound: a reply waits in the Inbox's outreach queue, opened.
  if (kind === "outreach_reply") return `/inbox?queue=outreach&open=${encodeURIComponent(id)}`;

  // An erase waits on Privacy: its card opens the person's page, which says who it is about.
  if (kind === "person_erase") return "/settings/privacy#waiting";

  // Revenue's rules for asking are one ask for every site, on Settings, Site tracking itself.
  if (kind === "site_tracking" && id === "rules") return base;
  if (kind === "journey" && id.endsWith(":held")) return `/journeys/${encodeURIComponent(id.slice(0, -5))}?people=held`;
  // The paid area's held people: the audience's own page, at its notice.
  if (kind === "ad_audience" && id.endsWith(":held")) return `/ads/${encodeURIComponent(id.slice(0, -5))}#held`;
  // New words for the ads question: Settings, Privacy, at the question.
  if (kind === "ad_audience" && id === "question") return "/settings/privacy#question";
  if (kind === "archive_entry") return `/campaigns/${encodeURIComponent(id)}#archive`;
  // Pages depth: a page's test, at its Test card; an address's menu, at its Menu screen.
  if (kind === "page" && id.endsWith(":test")) return `/pages/${encodeURIComponent(id.slice(0, -5))}#test`;
  if (kind === "page" && id.startsWith("menu:")) return id === "menu:own" ? "/pages?menu=1" : `/pages?menu=1&address=${encodeURIComponent(id.slice(5))}`;
  // A line due by hand on one network: the post's page, at that network's line (its card's address).
  if (kind === "post" && id.includes(":")) {
    const [post, account] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)];
    return `/posts/${encodeURIComponent(post)}#by-hand-${encodeURIComponent(account)}`;
  }
  // A sequence's held people wait on the sequence's own page.
  if (kind === "sequence" && id.endsWith(":people")) return `/outreach/${encodeURIComponent(id.slice(0, -7))}`;
  // Counting visits on every site is one ask, on Settings, Results.
  if (kind === "site_tracking" && id === "counting") return "/settings/tracking#counting";
  // A waiting answer lives on the mention it answers, which only the reply's row names: `askPageFor` reads it.
  if (kind === "reply") return null;
  return `${base}/${encodeURIComponent(id)}`;
}

/** `askPage`, reading what the id alone cannot say: the mention a waiting answer belongs to. */
export async function askPageFor(dbx: Db, kind: string, id: string): Promise<string | null> {
  if (kind !== "reply") return askPage(kind, id);
  const [row] = await dbx.select({ mentionId: replies.mentionId }).from(replies).where(eq(replies.id, id)).limit(1);
  return row ? `/inbox?open=${encodeURIComponent(row.mentionId)}` : null;
}
