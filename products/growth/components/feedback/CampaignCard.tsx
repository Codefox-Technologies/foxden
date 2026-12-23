import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Card } from "@/packages/brand/react/controls";
import { figure } from "@/lib/audience/words";
import { getCampaign } from "@/lib/campaigns/campaigns";
import { getDb } from "@/lib/db/client";
import { askIdsOf } from "@/lib/feedback/asks";
import { surveyRound } from "@/lib/feedback/results";
import { getReviewSite, reviewRequests } from "@/lib/feedback/reviews";
import { getSurveyRow } from "@/lib/feedback/surveys";
import { REVIEW_COPY } from "@/lib/feedback/words";

/**
 * A survey's numbers are each reader's own answer links, never tracked links, so without this card a
 * survey email would read as nobody clicked.
 */
export async function FeedbackCampaignCard({ campaignId }: { campaignId: string }) {
  const db = getDb();
  const campaign = await getCampaign(db, campaignId);
  if (!campaign) return null;
  const ids = askIdsOf(campaign.frozen?.document ?? campaign.document);
  const lines: Array<{ key: string; text: React.ReactNode }> = [];
  for (const surveyId of ids.surveys) {
    const survey = await getSurveyRow(db, surveyId);
    if (!survey) continue;
    const round = campaign.frozen ? await surveyRound(db, survey, campaignId) : null;
    lines.push({
      key: surveyId,
      text: (
        <>
          {survey.name}
          {round ? `: ${figure(round.figure.n)} of ${figure(round.asked)} asked answered` : ": answers arrive once it is sent"}
        </>
      ),
    });
  }
  if (ids.sites.length) {
    const asked = campaign.frozen ? (await reviewRequests(db, 200)).find((r) => r.campaignId === campaignId) : undefined;
    for (const siteId of ids.sites) {
      const site = asked?.sites.find((s) => s.siteId === siteId);
      const name = site?.name ?? (await getReviewSite(db, siteId))?.name ?? "A review site";
      lines.push({
        key: siteId,
        text: !asked
          ? `${name}: what came of it shows once it is sent`
          : site?.kind === "own_page"
            ? `Wrote on your own page: ${figure(site.wrote ?? 0)}`
            : `Went through to ${name}: ${site?.people === null || site?.people === undefined ? "not tracked" : figure(site.people)}`,
      });
    }
  }
  if (lines.length === 0) return null;
  return (
    <Card>
      <CardHeader
        title="What it asks"
        subtitle={`A survey's numbers and your own review page open each reader's own page; they are not counted as clicks.${ids.sites.length ? ` ${REVIEW_COPY.wentThroughLine}` : ""}`}
        ruled
      />
      <CardBody>
        <ul className="growth-split" aria-label="What it asks">
          {lines.map((l) => (
            <li key={l.key} className="growth-split-row">
              <span>{l.text}</span>
            </li>
          ))}
        </ul>
      </CardBody>
    </Card>
  );
}
