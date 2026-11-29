"use client";

import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { formatCentimes } from "@/common/money";
import { cx, timeAgo } from "@/components/ui";
import { Avatar } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { CompanyMark } from "@/components/company-mark";
import { TestBadge } from "@/components/test-record";
import { weightedCentimes } from "@/modules/deals/board-focus";
import { CloseDate, MoveMenu, Outcome, OwnerFace, StageAge, Warmth, type StageInfo } from "./deal-bits";
import { ROW_PAGE, ShowMore } from "./deal-table";
import { titleAfterCompany, type SerializedDeal } from "./deal-row";
import { sortDeals } from "./sort";
import styles from "./opportunities.module.css";

/**
 * How far along the pipeline a deal is, one segment per open stage: filled to
 * its stage while open, all of them once won, and for a loss up to the stage
 * it was lost at.
 */
function StageTrack({ deal, openStages }: { deal: SerializedDeal; openStages: StageInfo[] }) {
  const reached =
    deal.status === "won"
      ? openStages.length - 1
      : deal.status === "lost"
        ? openStages.findIndex((s) => s.name === deal.lostFrom)
        : openStages.findIndex((s) => s.id === deal.stageId);
  return (
    <span className={styles.track} data-status={deal.status} aria-hidden>
      {openStages.map((s, i) => (
        <span key={s.id} data-on={i <= reached ? "" : undefined} />
      ))}
    </span>
  );
}

export function DealCards({
  deals,
  today,
  empty,
  stages,
  onMove,
}: {
  deals: SerializedDeal[];
  today: string;
  empty: ReactNode;
  stages: StageInfo[];
  onMove: (deal: SerializedDeal, stageId: string) => void;
}) {
  const t = useTranslations("deals");
  const [shown, setShown] = useState(ROW_PAGE);
  const sorted = useMemo(() => sortDeals(deals, null), [deals]);
  const openStages = stages.filter((s) => !s.isWon && !s.isLost);
  if (sorted.length === 0) return <>{empty}</>;
  return (
    <div>
      <ul className="-m-1 grid gap-3 p-1 sm:grid-cols-2 xl:grid-cols-3 min-[900px]:max-h-[calc(100dvh-4.5rem)] min-[900px]:overflow-y-auto min-[900px]:overscroll-contain">
        {sorted.slice(0, shown).map((deal) => {
          const weighted =
            deal.status === "open" && deal.valueCentimes && deal.stageProbability !== null
              ? formatCentimes(weightedCentimes(BigInt(deal.valueCentimes), deal.stageProbability), deal.currency)
              : null;
          return (
            <li key={deal.id} className="fx-card row-host group relative flex min-w-0 flex-col p-4 hover:border-primary/15 hover:shadow-md">
              <div className="flex items-start gap-3">
                <CompanyMark name={deal.companyName ?? deal.title} image={deal.companyLogo} size="md" />
                <div className="min-w-0 flex-1">
                  <Link href={`/deals/${deal.id}`} title={deal.title} className="row-link block truncate font-semibold group-hover:text-accent-700">
                    {deal.companyName ?? deal.title}
                  </Link>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {deal.companyName ? titleAfterCompany(deal.title, deal.companyName) : deal.contactName}
                  </p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="text-sm font-semibold tabular-nums">
                    {deal.valueCentimes ? formatCentimes(deal.valueCentimes, deal.currency) : " "}
                  </p>
                  {weighted ? <p className="text-xs text-muted-foreground tabular-nums">{t("list.board.weighted", { value: weighted })}</p> : null}
                </div>
              </div>

              <div className="mt-4">
                <StageTrack deal={deal} openStages={openStages} />
                <p className="mt-1.5 flex items-baseline justify-between gap-2 text-xs">
                  <span className={cx("truncate font-medium", deal.stageIsWon && "text-success-700", deal.stageIsLost && "text-danger-700")}>
                    {deal.stageName}
                  </span>
                  {deal.status === "open" && deal.stageProbability !== null ? (
                    <span className="text-muted-foreground tabular-nums">{deal.stageProbability}%</span>
                  ) : null}
                </p>
              </div>

              <dl className={styles.facts}>
                <div>
                  <dt>{deal.status === "open" ? t("table.expectedClose") : t("list.card.closed")}</dt>
                  <dd>{deal.status === "open" ? <CloseDate deal={deal} today={today} /> : <Outcome deal={deal} today={today} />}</dd>
                </div>
                <div>
                  <dt>{t("table.lastActivity")}</dt>
                  <dd suppressHydrationWarning>{timeAgo(deal.lastActivityAt)}</dd>
                </div>
                <div>
                  <dt>{t("table.contact")}</dt>
                  <dd className="flex min-w-0 items-center gap-1.5">
                    <Avatar name={deal.contactName} image={deal.contactPhoto} hue={personHue(deal.contactId)} person={deal.contactId} size="xs" />
                    <span className="truncate">{deal.contactName}</span>
                  </dd>
                </div>
                <div>
                  <dt>{t("table.owner")}</dt>
                  <dd className="flex min-w-0 items-center gap-1.5">
                    <OwnerFace deal={deal} />
                    <span className={cx("truncate", !deal.ownerName && "text-muted-foreground")}>{deal.ownerName ?? t("list.card.noOwner")}</span>
                  </dd>
                </div>
                {deal.custom.map((fact) => (
                  <div key={fact.label}>
                    <dt>{fact.label}</dt>
                    <dd className="truncate" title={fact.value}>{fact.value}</dd>
                  </div>
                ))}
              </dl>

              {deal.status === "lost" && deal.lostReason ? (
                <p className="mt-3 line-clamp-2 text-xs text-muted-foreground">{deal.lostReason}</p>
              ) : null}

              <div className="mt-auto flex items-center justify-between gap-2 pt-3">
                <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                  <StageAge deal={deal} />
                  <Warmth deal={deal} />
                  {deal.testRecord ? <TestBadge /> : null}
                </span>
                <MoveMenu deal={deal} stages={stages} onMove={onMove} className={styles.moveVisible} />
              </div>
            </li>
          );
        })}
      </ul>
      <ShowMore shown={shown} total={sorted.length} onMore={() => setShown((n) => n + ROW_PAGE)} />
    </div>
  );
}
