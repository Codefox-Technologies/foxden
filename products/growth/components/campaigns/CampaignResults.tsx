import { WhoSawWhatCard } from "@/components/emails/WhoSawWhat";
import { hrefWith } from "@codefox/shared/list/params.ts";
import { LinkSentence, type LinkSentencePart } from "@/packages/brand/react/LinkSentence";
import { SendResults } from "@/components/results/SendResults";
import type { CampaignView } from "@/lib/campaigns/campaigns";
import type { Counts } from "@/lib/campaigns/counts";
import { campaignResults } from "@/lib/campaigns/results";

export interface CampaignResultsProps {
  campaign: CampaignView;
  results: NonNullable<Awaited<ReturnType<typeof campaignResults>>>;
  counts: Counts;
  standing: { sent: number; toSend: number };
  base: string;
  /** As it was sent, rendered with the viewer's own name. */
  emailHtml: string;
}

export function CampaignResults({ campaign: c, results, counts, base, emailHtml }: CampaignResultsProps) {
  const trouble: LinkSentencePart[] = [];
  // Only those that failed on the way to the mail service (refused, or no answer): bounces and those never
  // sent are the story's own.
  if (counts.failed) trouble.push({ href: hrefWith(base, { state: "failed" }), count: counts.failed, words: "failed on the way to the mail service" }, " (not a bounce): the recipients below say why");
  if (trouble.length) trouble.push(".");
  return (
    <>
      <SendResults campaign={c} results={results} emailHtml={emailHtml} recipientsHref={hrefWith(base, { state: "skipped" })} />
      {trouble.length ? <LinkSentence size="body" className="growth-campaign-trouble" parts={trouble} /> : null}
      {results.whoSawWhat ? <WhoSawWhatCard rows={results.whoSawWhat} /> : null}
    </>
  );
}
