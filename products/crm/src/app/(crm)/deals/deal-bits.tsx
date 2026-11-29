"use client";

import { useTranslations } from "next-intl";
import { ArrowRightLeft, CalendarDays, Check, Flame, Hourglass, Snowflake, Trophy, UserRound, XCircle } from "lucide-react";
import { shortDate } from "@codefox/shared/format";
import { formatZoneFor } from "@/common/time-zone";
import { displayDateFormat } from "@/common/date-format";
import { cx, formatDate } from "@/components/ui";
import { Avatar } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@brand/react/Popover";
import type { StageRole } from "@/modules/pipelines/roles";
import type { Hue } from "@/common/tones";
import type { SerializedDeal } from "./deal-row";
import styles from "./opportunities.module.css";

/** A stage as the board knows it. */
export interface StageInfo {
  id: string;
  name: string;
  slug: string;
  position: number;
  isWon: boolean;
  isLost: boolean;
  /** The stage's own weight, 0 to 100. Null when nobody has set one. */
  probability: number | null;
  /** The colour an admin gave it; null wears the hue of its place (`stageHues`). */
  color?: Hue | null;
  /** What the stage is for, which rules read instead of its name (Anselm). */
  role?: StageRole | null;
  /** The won stage: a win needs a company (DEAL-16). */
  needsCompany?: boolean;
}

/**
 * A business date or an instant, in the instance's zone and date format. The
 * "D MMM YYYY" style keeps its short card form ("20 Nov", "3 Oct 2025"); a
 * numeric one is written whole ("20/11/2026"), as a year cannot be dropped from it.
 */
export function day(value: string, today: string): string {
  if (displayDateFormat() !== "D MMM YYYY") return formatDate(value);
  return shortDate(value, { timeZone: formatZoneFor(value), now: `${today}T12:00:00Z` });
}

/** Whole days from `today` to a business date; negative once it has passed. */
export function daysUntil(date: string, today: string): number {
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

/**
 * The expected close as a mark: red once it has passed, the accent inside this
 * month, quiet after that, and a faint "No close date" on an open deal without
 * one. A closed deal shows how it closed instead (`Outcome`).
 */
export function CloseDate({ deal, today, quietEmpty = false }: { deal: SerializedDeal; today: string; quietEmpty?: boolean }) {
  const t = useTranslations("deals.list.card");
  if (deal.status !== "open") return null;
  if (!deal.expectedClose) {
    return quietEmpty ? null : <span className={cx(styles.mark, styles.faint)}>{t("noDate")}</span>;
  }
  const late = deal.expectedClose < today;
  const thisMonth = deal.expectedClose.slice(0, 7) === today.slice(0, 7);
  return (
    <span
      className={cx(styles.mark, late ? styles.danger : thisMonth ? styles.accent : undefined)}
      title={t(late ? "closePassedTitle" : "closeTitle", { date: day(deal.expectedClose, today), days: Math.abs(daysUntil(deal.expectedClose, today)) })}
    >
      <CalendarDays size={12} aria-hidden />
      {day(deal.expectedClose, today)}
      {late ? <span className="sr-only">{t("passed")}</span> : null}
    </span>
  );
}

/** Days in the current stage, from the team's `deal_stage_age_shown_days` on (N3); amber once the deal counts as stuck (by its stage's own days, else the team's `deal_stuck_days`). */
export function StageAge({ deal }: { deal: SerializedDeal }) {
  const t = useTranslations("deals");
  const stuck = deal.attention.includes("stuck");
  if (deal.status !== "open" || (!deal.ageShown && !stuck)) return null;
  return (
    <span className={cx(styles.mark, stuck && styles.warn)} title={t("daysInStage", { count: deal.stageAgeDays })}>
      <Hourglass size={12} aria-hidden />
      {t("daysInStage", { count: deal.stageAgeDays })}
    </span>
  );
}

/** Warm and cold only: a cooling deal is the normal case and says nothing. */
export function Warmth({ deal }: { deal: SerializedDeal }) {
  const t = useTranslations("deals.list.card");
  if (deal.status !== "open") return null;
  if (deal.cold) {
    return (
      <span className={cx(styles.mark, styles.danger)} title={`${deal.warmthScore}/100`}>
        <Snowflake size={12} aria-hidden />
        {t("cold", { count: deal.idleDays })}
      </span>
    );
  }
  if (deal.warm) {
    return (
      <span className={cx(styles.mark, styles.good)} title={`${deal.warmthScore}/100`}>
        <Flame size={12} aria-hidden />
        {t("warm")}
      </span>
    );
  }
  return null;
}

/** How a closed deal ended, when, and for a loss the stage it was lost at. */
export function Outcome({ deal, today }: { deal: SerializedDeal; today: string }) {
  const t = useTranslations("deals.list.card");
  if (deal.status === "open") return null;
  const when = day(deal.stageEnteredAt, today);
  if (deal.status === "won") {
    return (
      <span className={cx(styles.mark, styles.outcome, styles.good)}>
        <Trophy size={12} aria-hidden />
        {t("won", { date: when })}
      </span>
    );
  }
  return (
    <span className={cx(styles.mark, styles.outcome, styles.danger)}>
      <XCircle size={12} aria-hidden />
      {deal.lostFrom ? t("lostAt", { date: when, stage: deal.lostFrom }) : t("lost", { date: when })}
    </span>
  );
}

/** Who owns it: their face, or a dashed ring that says nobody does. */
export function OwnerFace({ deal, size = "xs" }: { deal: Pick<SerializedDeal, "ownerId" | "ownerName" | "ownerPhoto">; size?: "xs" | "sm" }) {
  const t = useTranslations("deals.list.card");
  if (!deal.ownerName) {
    return (
      <span className={styles.noOwner} title={t("noOwner")} aria-label={t("noOwner")} role="img">
        <UserRound size={11} aria-hidden />
      </span>
    );
  }
  return <Avatar name={deal.ownerName} image={deal.ownerPhoto} hue={personHue(deal.ownerId)} person={deal.ownerId} size={size} label={deal.ownerName} />;
}

/**
 * Move a deal without dragging it: the board's drag needs a mouse, so on a
 * phone, a keyboard or a screen reader this menu is the way to change a stage.
 * It runs the same move as a drop, with the same questions.
 */
export function MoveMenu({
  deal,
  stages,
  onMove,
  className,
}: {
  deal: SerializedDeal;
  stages: StageInfo[];
  onMove: (deal: SerializedDeal, stageId: string) => void;
  className?: string;
}) {
  const t = useTranslations("deals.list.card");
  const open = stages.filter((s) => !s.isWon && !s.isLost);
  const closed = stages.filter((s) => s.isWon || s.isLost);
  const item = (stage: StageInfo) => {
    const here = stage.id === deal.stageId;
    return (
      <MenuItem key={stage.id} disabled={here} tone={stage.isLost ? "danger" : undefined} onSelect={() => onMove(deal, stage.id)}>
        <span className="min-w-0 flex-1 truncate">{stage.name}</span>
        {here ? <Check size={14} aria-label={t("current")} /> : stage.probability !== null && !stage.isWon && !stage.isLost ? (
          <span className="text-xs text-muted-foreground tabular-nums">{stage.probability}%</span>
        ) : null}
      </MenuItem>
    );
  };
  return (
    <Menu>
      <MenuTrigger className={cx(styles.moveButton, className)} aria-label={t("moveLabel", { name: deal.companyName ?? deal.title })} title={t("move")}>
        <ArrowRightLeft size={14} aria-hidden />
      </MenuTrigger>
      <MenuContent align="end" aria-label={t("moveTo")}>
        <p className={styles.menuLabel}>{t("moveTo")}</p>
        {open.map(item)}
        <div role="separator" className="fx-menu-sep" />
        {closed.map(item)}
      </MenuContent>
    </Menu>
  );
}
