import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import { createCampaign, updateCampaign, type CampaignRow } from "@/lib/campaigns/campaigns";
import { companyName } from "@/lib/company/name";
import type { Db } from "@/lib/db/client";
import { blankDocument, blockId, type Block, type EmailDocument } from "@/lib/design/document";
import { readAsks } from "./asks";
import { REVIEW_LIMITS, REVIEW_REFUSE } from "./words";

/** Nothing here sends: it is a draft like any other. */

const greeting = (): Block => ({
  type: "text",
  id: blockId(),
  align: "left",
  content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hi " }, { type: "mergeField", attrs: { field: "first_name", fallback: "there" } }, { type: "text", text: "," }] }] },
});
const line = (words: string): Block => ({ type: "text", id: blockId(), align: "left", content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: words }] }] } });

export const monthOf = (now: Date): string => new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(now);

export async function createReviewCampaign(db: Db, by: User, siteIds: unknown, opts: { name?: unknown } = {}, now: Date = new Date()): Promise<Refused | CampaignRow> {
  const company = await companyName(db);
  const ids = [...new Set(Array.isArray(siteIds) ? siteIds.filter((x): x is string => typeof x === "string") : [])];
  if (ids.length === 0) return { error: REVIEW_REFUSE.noSites };
  if (ids.length > REVIEW_LIMITS.sitesPerEmail) return { error: REVIEW_REFUSE.tooMany };
  const ask: Block = { type: "review", id: blockId(), siteIds: ids, align: "center" };
  const probe = await readAsks(db, { blocks: [ask] });
  if (probe.problems.length || Object.keys(probe.asks.sites).length !== ids.length) return { error: probe.problems[0] ?? REVIEW_REFUSE.notFound };
  const sentence = "Would you tell others what it is like to work with us? It helps people like you decide.";
  const document: EmailDocument = { ...blankDocument(), blocks: [greeting(), line(sentence), ask, line(`Thank you, ${company}`)] };
  const made = await createCampaign(db, by, { from: { kind: "blank" }, name: opts.name === undefined || opts.name === "" ? `Review request: ${monthOf(now)}` : opts.name });
  if ("error" in made) return made;
  return updateCampaign(db, by, made.id, { document, subject: "Would you share your experience?" });
}
