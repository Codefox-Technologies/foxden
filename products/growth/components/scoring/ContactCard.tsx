import { Chip } from "@/packages/brand/react/controls";
import { FluidSpark } from "@/packages/brand/react/FluidCharts";
import { SectionHead } from "@/packages/brand/react/Frame";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import type { User } from "@/lib/auth/session";
import { canManage } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { liveModel } from "@/lib/scoring/live";
import { contactScore, scoreTrend } from "@/lib/scoring/people";
import { SCORE_COPY, signed, THRESHOLD_TONE } from "@/lib/scoring/words";
import { ScoreMenu } from "./ScoreMenu";
import "@/components/audience/audience.css";

/** A person who asked not to be scored says so; while scoring is off the card is not drawn. */
export async function ScoringContactCard({ contactId, name, user }: { contactId: string; name: string; user: User }) {
  const db = getDb();
  const [score, live] = await Promise.all([contactScore(db, contactId), liveModel(db)]);
  if (!score.on && !score.objection) return null;
  const manage = canManage(user);
  const groups = live?.model.groups ?? [];
  if (score.objection) {
    return (
      <section className="growth-stack">
        <SectionHead title={SCORE_COPY.cardTitle} />
        <p className="growth-muted">
          Not scored: {score.objection.how === "person" ? "they asked" : "recorded at their request"} on <LocalTime at={score.objection.at} format="date" />. Only they can undo it, from their preferences page.
        </p>
      </section>
    );
  }
  const trend = await scoreTrend(db, contactId, 90);
  const previous = trend.at(-8)?.value;
  const first = trend.findIndex((t) => t.value > 0);
  const since = first < 0 ? [] : trend.slice(Math.max(0, first - 1));
  return (
    <section className="growth-stack growth-score-card">
      <SectionHead
        title={SCORE_COPY.cardTitle}
        actions={<ScoreMenu contactId={contactId} name={name} groups={groups.map((g) => ({ id: g.id, name: g.name }))} manage={manage} objected={false} />}
      />
        <div className="growth-stack">
          <div className="growth-score-now">
            <span className="growth-score-figure">{score.value}</span>
            {score.band ? (
              <Chip size="sm" tone={THRESHOLD_TONE[score.band.tone]}>
                {score.band.name}
              </Chip>
            ) : null}
            <span className="growth-score-said">
              {previous != null && score.value !== previous ? <span>{signed(score.value - previous)} since last week</span> : null}
              {score.topInterest ? <span className="growth-muted">{SCORE_COPY.mostInterested(score.topInterest.name)}</span> : null}
            </span>
            {/* Drawn once there is a week of days since the first point. */}
            {since.length >= 7 ? (
              <span className="growth-score-spark">
                <FluidSpark label={`${name}'s score, since their first point`} values={since.map((t) => Math.max(0, t.value))} />
              </span>
            ) : null}
          </div>
          {groups.length && score.groups.some((g) => g.value > 0) ? (
            <p className="growth-score-groups">
              <span className="growth-muted">Interest</span>
              {score.groups.filter((g) => g.value > 0).map((g) => (
                <span key={g.name}>
                  {g.name} <b>{g.value}</b>
                </span>
              ))}
            </p>
          ) : null}
        </div>
    </section>
  );
}
