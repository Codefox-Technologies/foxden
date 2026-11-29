import { hrefWith } from "@codefox/shared/list/params";
import { CardBody, CardFooter, CardHeader } from "@brand/react/Card";
import { Card } from "@brand/react/controls";
import { Link } from "@brand/react/Link";
import { Threshold } from "@brand/react/Marks";
import { TimeAxis } from "@brand/react/Now";
import { db } from "@/db/client";
import { businessDateString } from "@/common/business-days";
import { formatCentimes } from "@/common/money";
import { displayTimeZone } from "@/common/time-zone";
import { listBoardDeals } from "@/modules/deals/repository";
import { closeRunway } from "@/modules/deals/close-runway";
import { listPipelinesWithStages } from "@/modules/pipelines/service";
import { recordWords } from "@/lib/record-words";

// Every open deal the runway could draw, whatever the board shows at once.
const RUNWAY_LIMIT = 1000;

/**
 * Fennec's instrument on the Overview (den canon v9, section 8): open deals
 * by their expected close date, a lane per stage, on the den library's time
 * axis and its one "now" marker. Reads the board's own query, so it counts
 * what the Opportunities page shows, test records left out.
 */
export async function CloseDates({ ownerId, title, now }: { ownerId?: string; title?: string; now: Date }) {
  const [deals, pipelines, w] = await Promise.all([
    listBoardDeals(db, { ownerId, status: "open", limit: RUNWAY_LIMIT }),
    listPipelinesWithStages(db),
    recordWords(),
  ]);
  const stages = pipelines.flatMap((pipeline) => pipeline.stages.map((stage) => ({ id: stage.id, name: stage.name, pipelineName: pipeline.name, isWon: stage.isWon, isLost: stage.isLost })));
  const today = businessDateString(now);
  const runway = closeRunway(deals.map((deal) => ({ ...deal, expectedClose: deal.expectedClose ?? null })), stages, today);
  const zone = displayTimeZone();
  const nowLabel = `now · ${new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: zone }).format(now)}`;
  const board = hrefWith("/deals", { owner: ownerId, status: "open" });
  const footer = [
    runway.undated.count > 0 && `${runway.undated.count} ${w(runway.undated.count === 1 ? "open opportunity has" : "open opportunities have")} no close date${runway.undated.values.length ? `, ${runway.undated.values.map((v) => formatCentimes(v.centimes, v.currency)).join(" and ")}` : ""}`,
    runway.earlier > 0 && `${runway.earlier} were due before the runway starts`,
    runway.later > 0 && `${runway.later} are due after it ends`,
  ].filter(Boolean).join(" · ");
  return (
    <section aria-label={title ?? "Close dates"}>
      <Card>
        <CardHeader title={title ?? "Close dates"} aside={`${runway.shown} dated${runway.overdue ? `, ${runway.overdue} past close` : ""}`}
          actions={<Link href={board} standalone>{w("Open the board")}</Link>} />
        <CardBody>
          <Threshold>Marked within 7 days of the close date, and once it has passed · a square&apos;s area is the deal&apos;s value</Threshold>
          {runway.lanes.length > 0
            ? <TimeAxis label={w("Open opportunities by close date, per stage")} span={runway.span} now={now.getTime()} nowLabel={nowLabel}
                soonUntil={runway.soonUntil} lanes={runway.lanes} labelFit="shift" />
            : <p className="text-sm text-muted-foreground">{w("No open opportunity closes in the six weeks ahead or the three behind.")}</p>}
        </CardBody>
        {footer && <CardFooter>{footer}</CardFooter>}
      </Card>
    </section>
  );
}
