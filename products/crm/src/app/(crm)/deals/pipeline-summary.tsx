import Link from "next/link";
import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { ArrowRightLeft, CalendarClock, Layers, Scale, TriangleAlert, UserRound, Users } from "lucide-react";
import { formatCentimes } from "@/common/money";
import { cx } from "@/components/ui";
import { Figure, FiguresBand } from "@brand/react/Figures";
import { ScopeLine } from "@brand/react/Frame";
import { Avatar } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import type { CurrencyTotal, Focus, PipelinePulse } from "@/modules/deals/board-focus";
import styles from "./opportunities.module.css";

/** One owner in the "Who owns it" band, with where pressing them goes. */
export interface OwnerChip {
  key: string;
  name: string;
  photo: string | null;
  open: number;
  weighted: CurrencyTotal[];
  href: string;
  on: boolean;
}

const amounts = (totals: CurrencyTotal[]) => totals.map(({ currency, total }) => formatCentimes(total, currency));

/**
 * The pipeline at a glance, in the Opportunities head band (den canon v9, a
 * collection): what it is worth once each deal is weighted by its stage, what
 * is open, what closes this month, what moved this week and what needs
 * someone, as the library's figures band, then who owns it. It reads one
 * pipeline and one owner (or the whole team); search and the other filters
 * narrow the list, not these figures. Three of the figures and every owner
 * are a press away from the deals behind them. `scope` says whose figures
 * they are, as the Overview does: a member reads their own (the team's
 * numbers are for admins and managers, `seesTeam`), with no owners row
 * (`team` null), while the list below still shows every record.
 */
export async function PipelineSummary({
  pulse,
  commission,
  commissionPct,
  month,
  focus,
  focusHref,
  owners,
  team,
  scope,
  movedDays,
  rulesEdit,
  rulesNote,
}: {
  pulse: PipelinePulse;
  commission: CurrencyTotal[];
  /** Null: the instance has no expected_commission_pct, so no estimate is shown. */
  commissionPct: number | null;
  /** The business month by name, for "Expected close in October". */
  month: string;
  focus: Focus | null;
  focusHref: (focus: Focus | null) => string;
  owners: OwnerChip[];
  /** Null for a viewer who reads only their own numbers: no owners band. */
  team: { href: string; on: boolean; open: number } | null;
  /** Whose figures these are: "Your pipeline", "Whole team" or the owner picked. */
  scope: string;
  /** The team's `deal_moved_days`, said in the Moved tile. */
  movedDays: number;
  /** An admin's pencil for moved, stuck, cold and warm (DEAL-10); null for anyone else. */
  rulesEdit?: ReactNode;
  /** The numbers the pencil changes, said beside it. */
  rulesNote?: string;
}) {
  const t = await getTranslations("deals.list.summary");
  const toggle = (f: Focus) => focusHref(focus === f ? null : f);
  const attentionParts = [
    pulse.attention.overdue ? t("overdue", { count: pulse.attention.overdue }) : null,
    pulse.attention.cold ? t("cold", { count: pulse.attention.cold }) : null,
    pulse.attention.stuck ? t("stuck", { count: pulse.attention.stuck }) : null,
  ].filter(Boolean);
  const fee = amounts(commission);

  // Den canon v9's collection head (4.5, 7.1): the scope once, then the library's figures band. Three
  // figures name what the board can be narrowed to, so they are filter figures: pressing one shows those
  // deals, pressed while it holds, and pressing it again shows them all (one filter, two ways in).
  const money = (totals: CurrencyTotal[]) => totals.length ? totals.map((line) => <span key={line.currency} className="block">{formatCentimes(line.total, line.currency)}</span>) : "0";
  return (
    <section aria-labelledby="pipeline-pulse" className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <ScopeLine id="pipeline-pulse" icon={<Users size={16} />} scope={<><span className="sr-only">{t("title")}: </span><span data-summary-scope>{scope}</span></>}>
          {rulesNote ? `· ${rulesNote}` : null}
        </ScopeLine>
        {rulesEdit}
    {/* Who owns it: Fennec's own filter, a chip per owner with what they carry. */}
    {team ? <div className={cx("flex flex-wrap items-center gap-2 ml-auto", styles.owners)} aria-label={t("owners")} role="group">
          <span className="mr-1 text-xs text-muted-foreground">{t("owners")}</span>
          <Link
            href={team.href}
            scroll={false}
            aria-current={team.on ? "true" : undefined}
            className={cx(
              "inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs transition-colors",
              team.on
                ? "border-[var(--fx-accent)] bg-[var(--fx-accent-soft)] font-medium text-foreground"
                : "border-border bg-card text-muted-foreground hover:border-accent-300 hover:text-foreground",
            )}
          >
            <Users size={13} aria-hidden />
            {t("wholeTeam")}
            <span className="tabular-nums">{team.open}</span>
          </Link>
          {owners.map((owner) => (
            <Link
              key={owner.key}
              href={owner.href}
              scroll={false}
              aria-current={owner.on ? "true" : undefined}
              title={owner.on ? t("ownerClear") : t("ownerShow", { name: owner.name })}
              className={cx(
                "inline-flex max-w-full min-w-0 items-center gap-2 rounded-full border py-1 pr-3 pl-1 text-xs transition-colors",
                owner.on
                  ? "border-[var(--fx-accent)] bg-[var(--fx-accent-soft)] text-foreground"
                  : "border-border bg-card hover:border-accent-300",
              )}
            >
              {owner.key === "unassigned" ? (
                <span className="inline-grid size-5 shrink-0 place-items-center rounded-full border border-dashed border-[var(--fx-line-strong)] text-muted-foreground" aria-hidden>
                  <UserRound size={11} />
                </span>
              ) : (
                <Avatar name={owner.name} image={owner.photo} hue={personHue(owner.key)} person={owner.key} size="xs" />
              )}
              <span className="truncate font-medium">{owner.name}</span>
              <span className="shrink-0 text-muted-foreground tabular-nums">{t("ownerOpen", { count: owner.open })}</span>
              {owner.weighted.length ? (
                <span className="hidden shrink-0 text-muted-foreground tabular-nums sm:inline">
                  <span aria-hidden="true" className={styles.sep}>· </span>
                  {t("ownerWeighted", { value: amounts(owner.weighted).join(" · ") })}
                </span>
              ) : null}
            </Link>
          ))}
        </div> : null}
      </div>
      <FiguresBand label={t("title")}>
        <Figure icon={<Scale size={16} aria-hidden />} name={t("weighted")}
          value={<span data-metric="Weighted pipeline">{money(pulse.weighted)}</span>}
          detail={commissionPct !== null
            ? <>{t("weightedHint")} · {t("commission", { pct: commissionPct })} <span data-metric="Commission estimate">{fee.length ? fee.join(" · ") : "0"}</span></>
            : t("weightedHint")} />
        <Figure icon={<Layers size={16} aria-hidden />} name={t("open")}
          value={<span data-metric="Open pipeline">{money(pulse.open.values)}</span>}
          detail={pulse.open.noValue
            ? t("openWithoutValue", { count: pulse.open.count, missing: pulse.open.noValue })
            : t("openHint", { count: pulse.open.count })} />
        <Figure icon={<CalendarClock size={16} aria-hidden />} name={t("closing")}
          value={<span data-metric="Closing this month">{pulse.closing.count}</span>}
          detail={pulse.closing.count === 0 ? t("closingNone", { month }) : pulse.closing.values.length ? `${amounts(pulse.closing.values).join(" · ")} · ${t("closingIn", { month })}` : t("closingIn", { month })}
          filterHref={toggle("closing")} pressed={focus === "closing"} />
        <Figure icon={<ArrowRightLeft size={16} aria-hidden />} name={t("moved", { days: movedDays })}
          value={<span data-metric="Moved in 7 days">{pulse.moved.count}</span>}
          detail={[t("movedHint", { days: movedDays }), pulse.moved.won ? t("movedWon", { count: pulse.moved.won }) : null, pulse.moved.lost ? t("movedLost", { count: pulse.moved.lost }) : null].filter(Boolean).join(" · ")}
          filterHref={toggle("moved")} pressed={focus === "moved"} />
        {/* One severity per fact (canon 4.5): past close is ruby, gone cold or stuck is "needs doing". */}
        <Figure icon={<TriangleAlert size={16} aria-hidden />} name={t("attention")}
          tone={pulse.attention.overdue ? "urgent" : pulse.attention.count ? "attention" : "plain"}
          value={<span data-metric="Needs attention">{pulse.attention.count}</span>}
          detail={attentionParts.length ? attentionParts.join(" · ") : t("attentionNone")}
          filterHref={toggle("attention")} pressed={focus === "attention"} />
      </FiguresBand>
      {pulse.unweighted > 0 || pulse.tests > 0 ? (
        <p className="text-xs text-muted-foreground">
          {pulse.unweighted > 0 ? <span className="text-[var(--fx-warn)]">{t("unweighted", { count: pulse.unweighted })} </span> : null}
          {pulse.tests > 0 ? t("tests", { count: pulse.tests }) : null}
        </p>
      ) : null}
    </section>
  );
}
