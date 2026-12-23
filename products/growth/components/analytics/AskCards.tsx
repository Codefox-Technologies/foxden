import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { listReports, reportAsked } from "@/lib/results-reports/reports";
import { resultsReportSource } from "@/lib/outward/sources/results-report";
import type { WaitingItem } from "@/lib/outward/types";
import { analyticsReviews, ChangeList, mailRows } from "@/components/review/areas/analytics";
import { ReleaseCard } from "@/components/review/ReleaseCard";
import type { ReviewView } from "@/components/review/load";

/**
 * The decision is the review drawer's own (`analyticsReviews`), its action bound to the fingerprint the
 * drawer reads.
 */
function Card({ id, item, review, now, was, stays }: { id: string; item: WaitingItem; review: ReviewView; now: Record<string, string>; was: Record<string, string> | null; stays: string }) {
  const d = review.decision;
  return (
    <ReleaseCard
      id={id}
      by={item.askedBy}
      at={item.askedAt}
      note={item.note}
      asks={item.asks}
      release={d ? { says: d.confirm, blocked: d.blocked, release: d.release, sendBack: d.sendBack, reasonMax: d.reasonMax, stays } : null}
      waitingFor={review.readOnly ?? undefined}
    >
      <ChangeList now={now} was={was} facts />
    </ReleaseCard>
  );
}

export async function MailAskCard({ db, user, id }: { db: Db; user: User; id: string }) {
  const item = (await resultsReportSource.waiting(db, user)).find((x) => x.id === id);
  if (!item) return null;
  const [review, v] = await Promise.all([analyticsReviews.results_report!(db, user, item), listReports(db).then((all) => all.find((x) => x.report.id === id))]);
  if (!review || !v) return null;
  const r = v.report;
  const now = await mailRows(db, reportAsked(r), v.recipients, r.state === "waiting" ? undefined : r.parts);
  const was = r.state === "waiting" ? null : await mailRows(db, r, v.recipients.filter((x) => !x.pending));
  return <Card id="waiting" item={item} review={review} now={now} was={was} stays={r.state === "waiting" ? "The mail never sends." : "The mail sends as it was."} />;
}
