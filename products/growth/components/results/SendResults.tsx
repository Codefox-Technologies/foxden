import NextLink from "next/link";
import { AgainstUsual, type AgainstUsualRow } from "@/packages/brand/react/AgainstUsual";
import { FluidBarList } from "@/packages/brand/react/FluidCharts";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { StoryCard } from "@/packages/brand/react/StoryCard";
import { count, figure } from "@/lib/audience/words";
import type { CampaignRow } from "@/lib/campaigns/campaigns";
import { readCounts } from "@/lib/campaigns/counts";
import type { CampaignResults } from "@/lib/campaigns/results";
import { earlierSends, figuresOf, minutesWords, openedMoreThanOnce, storyHeadline, storyLegend, storyPeople, typicalMinutesToOpen, usualOf, usualTimeline } from "@/lib/campaigns/story";
import { SKIP_COPY } from "@/lib/campaigns/words";
import type { SkipReason } from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { OPENED_AT_LEAST } from "@/lib/tracking/words";
import { OpensChart } from "./Charts";
import "./results.css";

/** One decimal under ten. */
const pct = (share: number | null) => (share === null ? "" : share < 0.1 ? `${(Math.round(share * 1000) / 10).toLocaleString("en-GB")}%` : `${Math.round(share * 100)}%`);

function against(value: number, usual: number, higherIsBetter: boolean, said: (u: string) => { lower: string; higher: string; same: string }, usualLabel: string): { note: string; tone: AgainstUsualRow["tone"] } {
  const words = said(usualLabel);
  const near = Math.abs(value - usual) <= Math.max(usual * 0.1, 0.005);
  if (near) return { note: words.same, tone: "neutral" };
  const higher = value > usual;
  return { note: higher ? words.higher : words.lower, tone: higher === higherIsBetter ? "better" : "worse" };
}

/**
 * Every figure is `campaignResults`'s, the same `get_campaign_results` and the export give; opens are
 * always "at least". A send without tracking says so instead of numbers it does not have.
 */
export async function SendResults({ campaign, results, emailHtml, recipientsHref, openHref }: { campaign: CampaignRow; results: CampaignResults; emailHtml: string; recipientsHref?: string; openHref?: string }) {
  const db = getDb();
  const o = results.outcomes;
  const frozen = campaign.frozen!;
  const [earlier, counts, typical, again] = await Promise.all([
    earlierSends(db, campaign, 4),
    readCounts(db, campaign.id),
    results.tracked ? typicalMinutesToOpen(db, campaign) : Promise.resolve(null),
    results.tracked ? openedMoreThanOnce(db, campaign.id) : Promise.resolve(0),
  ]);
  const usual = usualOf(earlier.map(figuresOf));
  const mine = figuresOf(results);
  const people = storyPeople(o);
  const notSent = Object.entries(counts.skippedBy)
    .filter(([reason, n]) => reason !== "cancelled" && (n ?? 0) > 0)
    .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0));
  const notSentTotal = notSent.reduce((sum, [, n]) => sum + (n ?? 0), 0);

  const rows: AgainstUsualRow[] = [];
  // A usual of nothing is not a level to beat: when the tracked sends before it recorded no open (or no
  // click), the row says so instead of "higher than your usual 0%".
  const trackedBefore = earlier.filter((e) => e.tracked).length;
  const lastSends = trackedBefore === 1 ? "Your last send" : `Your last ${figure(trackedBefore)} sends`;
  if (results.tracked && mine.clicked !== null && usual.clicked !== null) {
    const a = usual.clicked === 0 ? { note: `Nobody clicked ${lastSends.charAt(0).toLowerCase()}${lastSends.slice(1)}`, tone: "neutral" as const } : against(mine.clicked, usual.clicked, true, (u) => ({ lower: `Under your usual ${u}`, higher: `Over your usual ${u}`, same: `About your usual ${u}` }), pct(usual.clicked));
    const top = Math.max(mine.clicked, usual.clicked) * 100;
    rows.push({ label: "Clicked", note: a.note, tone: a.tone, value: mine.clicked * 100, usual: usual.clicked * 100, max: Math.max(10, Math.ceil((top * 1.5) / 10) * 10), valueLabel: pct(mine.clicked), usualLabel: pct(usual.clicked) });
  }
  if (results.tracked && mine.opened !== null && usual.opened !== null) {
    const a = usual.opened === 0 ? { note: `${lastSends} had no opens recorded`, tone: "neutral" as const } : against(mine.opened, usual.opened, true, (u) => ({ lower: `Lower than your usual ${u}`, higher: `Higher than your usual ${u}`, same: `About your usual ${u}` }), pct(usual.opened));
    rows.push({ label: OPENED_AT_LEAST, note: a.note, tone: a.tone, value: mine.opened * 100, usual: usual.opened * 100, max: 100, valueLabel: pct(mine.opened), usualLabel: pct(usual.opened) });
  }
  if (usual.unsubscribed !== null) {
    const u = usual.unsubscribed;
    const uWords = u < 1 ? "under 1" : figure(Math.round(u));
    const a = mine.unsubscribed === 0 && u < 1 ? { note: "As usual", tone: "neutral" as const } : against(mine.unsubscribed, u, false, () => ({ lower: `Fewer than usual: usually ${uWords}`, higher: `More than usual: usually ${uWords}`, same: `Usually ${uWords}` }), uWords);
    rows.push({ label: "Unsubscribed", note: a.note, tone: a.tone, value: mine.unsubscribed, usual: u, max: Math.max(2, mine.unsubscribed, u) * 2, valueLabel: mine.unsubscribed === 0 ? "Nobody" : count(mine.unsubscribed, "person", "people"), usualLabel: uWords });
  }
  if (mine.delivered !== null && usual.delivered !== null) {
    const b = usual.bounced ?? 0;
    const note = `${count(o.bounced.n, "bounced", "bounced")}, usually ${b < 0.5 ? "none" : figure(Math.round(b))}`;
    const near = Math.abs(mine.delivered - usual.delivered) <= 0.01;
    rows.push({ label: "Delivered", note, tone: near ? "neutral" : mine.delivered > usual.delivered ? "better" : "worse", value: mine.delivered * 100, usual: usual.delivered * 100, max: 100, valueLabel: pct(mine.delivered), usualLabel: pct(usual.delivered) });
  }

  const notWhy = notSent.map(([r]) => SKIP_COPY[r as SkipReason].toLowerCase()).slice(0, 3).join(", ");
  const notSentLine = notSentTotal ? (
    recipientsHref ? (
      <NextLink className="growth-results-not-sent" href={recipientsHref}>
        <b>{figure(notSentTotal)}</b> on {frozen.topic.name} were not sent it: {notWhy}.
      </NextLink>
    ) : (
      <span>
        <b>{figure(notSentTotal)}</b> on {frozen.topic.name} were not sent it: {notWhy}.
      </span>
    )
  ) : undefined;
  const counted = results.links.filter((l) => !l.untracked);
  const clickedLinks = counted.filter((l) => l.clicks > 0);
  const unclicked = counted.length - clickedLinks.length;
  const notCounted = results.links.filter((l) => l.untracked);
  const steps = results.timeline?.hours.length ?? 0;
  const usualClimb = results.timeline && earlier.some((e) => e.timeline) ? usualTimeline(earlier.flatMap((e) => (e.timeline ? [e.timeline] : [])), steps) : null;

  // Nothing handed over yet (going out now, or stopped first): no story of zeros.
  if (o.sent === 0) {
    return (
      <section className="growth-send-results growth-results-going" aria-label={campaign.name}>
        <p className="growth-results-timing">
          {campaign.state === "sending" ? "It is going out now. Its figures start once the first copies are handed over." : campaign.state === "paused" ? "It was paused before any copy went." : "It was stopped before any copy went."}{" "}
          {openHref ? (
            <Link asChild>
              <NextLink href={openHref}>Open the email</NextLink>
            </Link>
          ) : null}
        </p>
        {notSentLine ? <p className="growth-results-muted growth-results-going-skipped">{notSentLine}</p> : null}
        <div className="growth-results-mail">
          <PreviewFrame html={emailHtml} title={`${campaign.name}, as a reader gets it`} scale={0.5} height={320} />
        </div>
      </section>
    );
  }

  return (
    <div className="growth-send-results">
      <div className="growth-results-grid growth-results-story">
        <StoryCard
          kicker={
            <>
              {campaign.name}, sent {campaign.startedAt ? <LocalTime className="growth-results-inherit" at={campaign.startedAt} format="date" /> : "not yet"} to {count(o.sent, "person", "people")}, {figure(o.delivered.n)} delivered
            </>
          }
          headline={storyHeadline({ tracked: results.tracked, outcomes: o, links: results.links })}
          people={results.tracked ? people : undefined}
          {...storyLegend(o)}
          chips={[
            ...(o.unsubscribed.n > 0 && usual.unsubscribed === null ? [{ value: figure(o.unsubscribed.n), label: "unsubscribed" }] : []),
            ...(o.spam.n > 0 ? [{ value: figure(o.spam.n), label: "marked it as spam" }] : []),
          ]}
        />
        {rows.length ? (
          <AgainstUsual bare title="Against your usual" aside={`Your last ${usual.sends === 1 ? "send" : `${usual.sends} sends`}`} rows={rows.map((row) => ({
            ...row,
            note: (
              <>
                {row.tone !== "neutral" && row.value !== row.usual ? <Icon name={row.value > row.usual ? "arrow-up" : "arrow-down"} size={14} /> : null}
                {row.note}
              </>
            ),
          }))} foot={notSentLine} />
        ) : (
          <section className="growth-results-card growth-results-usual-wait">
            <header className="growth-results-card-head">
              <h2>Against your usual</h2>
            </header>
            <p className="growth-results-muted">{usual.sends ? "Not tracked on the sends before it." : "Shows once a few sends have gone."}</p>
            {notSentLine ? <p className="growth-results-foot">{notSentLine}</p> : null}
          </section>
        )}
      </div>
      <div className="growth-results-grid growth-results-two">
        <section className="growth-results-section" aria-labelledby={`clicks-${campaign.id}`}>
          <SectionHead id={`clicks-${campaign.id}`} title="Clicks on the email itself" aside={results.tracked ? `${count(o.clicked.total, "click", "clicks")} from ${count(o.clicked.n, "person", "people")}` : undefined} />
          {results.tracked && counted.length ? (
            <div className="growth-results-clicks">
              <div className="growth-results-mail">
                <PreviewFrame html={emailHtml} title={`${campaign.name}, as a reader got it`} scale={0.5} height={320} />
              </div>
              <div className="growth-stack">
                {/* A link's people only where they differ from its clicks. */}
                <FluidBarList rows={clickedLinks.map((l) => ({ label: l.words || l.destination, value: l.clicks, valueLabel: figure(l.clicks), meta: l.people !== l.clicks ? `by ${count(l.people, "person", "people")}` : undefined }))} emptyLabel="No clicks yet." />
                {clickedLinks.length && unclicked ? <p className="growth-results-muted">{unclicked === 1 ? "One other link had no clicks." : `${figure(unclicked)} other links had no clicks.`}</p> : null}
              </div>
            </div>
          ) : (
            <>
              <p className="growth-results-muted">{results.tracked ? "Its links are not counted." : "Tracking was off, so clicks were not counted."}</p>
              <div className="growth-results-mail">
                <PreviewFrame html={emailHtml} title={`${campaign.name}, as a reader got it`} scale={0.5} height={320} />
              </div>
            </>
          )}
          {results.tracked && counted.length && notCounted.length ? (
            <p className="growth-results-muted">
              Not counted:{" "}
              {notCounted.map((l, i) => (
                <span key={l.linkId}>
                  {i ? "; " : ""}
                  {l.words || l.destination} ({l.untracked === "address" ? "goes as written" : "mail or phone"})
                </span>
              ))}
              .
            </p>
          ) : null}
        </section>
        <section className="growth-results-section" aria-labelledby={`opens-${campaign.id}`}>
          <SectionHead id={`opens-${campaign.id}`} title="Opens over time" aside={usualClimb ? "Beside your usual climb" : undefined} />
          {results.timeline && (o.opened.n > 0 || o.clicked.n > 0) ? (
            <>
              {/* The typical open is the median, so it is also when half the opens were in: said once. */}
              {o.opened.n > 0 && (typical !== null || again) ? (
                <p className="growth-results-timing">
                  {typical !== null ? <>The typical open came <b>{minutesWords(typical)}</b> after it went</> : null}
                  {typical !== null && again ? ", and " : null}
                  {again ? <><b>{figure(again)}</b> {again === 1 ? "person" : "people"} opened it more than once</> : null}.
                </p>
              ) : null}
              <OpensChart
                label={`${OPENED_AT_LEAST} and clicked, by the hours after it went${usualClimb ? ", beside the usual opens of the sends before it" : ""}`}
                hours={results.timeline.hours}
                opened={results.timeline.opened}
                clicked={results.timeline.clicked}
                usual={usualClimb}
              />
            </>
          ) : (
            <p className="growth-results-muted">{results.tracked ? "No opens or clicks yet." : "Tracking was off when it went."}</p>
          )}
          {results.tracked && o.clicked.onlyAutomatic > 0 ? (
            <p className="growth-results-muted">
              {count(o.clicked.onlyAutomatic, "person", "people")} of those who clicked did so only within a minute of it going: likely a mail scanner. Without them, {count(o.clicked.byPerson, "person", "people")} clicked.
            </p>
          ) : null}
        </section>
      </div>
    </div>
  );
}

