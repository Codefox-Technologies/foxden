import Link from "next/link";
import type { VersionRow } from "@/lib/pages/queries";
import type { ProposalSummary } from "@/lib/proposals/read";
import { ChevronIcon, HistoryIcon } from "@/components/icons";
import { CardHeader } from "@/packages/brand/react/Card";
import { VersionTimeline } from "./VersionTimeline";

/**
 * Vulpes' instrument in its card (den canon v9, §8; the lab's library-document), at the head of a page's history
 * (owner, ruling B): the page's versions on the suite's one "now". Where the screen is not the history
 * itself, the card carries the way there. Its head is the den library's `CardHeader`.
 */
export function VersionsCard({ pageId, title, versions, sessions, proposals, now, history = true }: { pageId: string; title: string; total?: number; versions: VersionRow[]; sessions: Map<number, string>; proposals: ProposalSummary[]; now: Date; history?: boolean }) {
  if (!versions.length) return null;
  return (
    <section className="fx-card lib-timeline-card" aria-labelledby="page-versions">
      <CardHeader
        className="lib-card-head"
        title={
          <span id="page-versions" className="lib-card-title">
            <HistoryIcon />
            Versions by date
          </span>
        }
        actions={
          history ? (
            <Link href={`/p/${pageId}/history`} className="lib-card-link">
              History
              <ChevronIcon size={14} />
            </Link>
          ) : undefined
        }
      />
      <VersionTimeline versions={versions} sessions={sessions} proposals={proposals} now={now} label={`${title}: its versions by date, up to now`} />
    </section>
  );
}
