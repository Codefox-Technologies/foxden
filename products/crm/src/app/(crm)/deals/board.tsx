"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMemo, useState, useTransition, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { ArrowUpRight, Trophy, XCircle } from "lucide-react";
import { formatCentimes, sumByCurrency } from "@/common/money";
import { LinkButton, cx, leadStatusTone, stageHues } from "@/components/ui";
import { EmptyState } from "@brand/react/feedback";
import { Avatar } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { toast } from "@brand/react/Toaster";
import { CompanyMark } from "@/components/company-mark";
import { useDealMoveCheck } from "@/components/stage-move-checks";
import { TestBadge } from "@/components/test-record";
import { barFraction } from "@codefox/shared/charts/geometry";
import { moveDealAction, updateDealAction } from "./actions";
import { setCustomFieldValueAction } from "../custom-field-actions";
import { useRequiredFill } from "@/components/required-fill";
import { CloseDate, MoveMenu, OwnerFace, Outcome, StageAge, Warmth, type StageInfo } from "./deal-bits";
import { DealCards } from "./deal-cards";
import { DealTable } from "./deal-table";
import { titleAfterCompany, totalsOf, weightedOf, type BoardGroup, type SerializedDeal, type View } from "./deal-row";
import { boardColumns, type BoardField } from "@/modules/boards/columns";
import { useLostReason, type LostReasonOption } from "./lost-dialog";
import { DiscoveryCard, DiscoveryGroup, useDiscoveryActs, type DiscoveryInfo } from "./discovery";
import { BoardScroller, type MapItem } from "./board-view";
import { discoveryDrop, type DiscoveryStage } from "@/modules/leads/discovery";
import { LeadStageHead } from "@/components/lead-stage-menu";
import { ClosedColumnMenu } from "./closed-column-menu";
import styles from "./opportunities.module.css";
import { StageRoleMenu } from "./stage-role-menu";
import { STAGE_KEY, type LeadStage } from "@/modules/leads/stage-roles";
import { BOARD_FIELDS_PARAM, parseBoardFields } from "@/modules/boards/card-fields";

interface PipelineInfo {
  slug: string;
  name: string;
  brandName: string;
  stages: StageInfo[];
}

/** Cards a column starts with, and grows by. */
const PAGE_SIZE = 12;

/**
 * The opportunities list in its three views. The board groups the deals by
 * stage, owner, brand or channel and moves a card by drag or by its Move menu;
 * the table and the cards share the stage strip above them. Which view, which
 * grouping and which stage are all in the URL, so a link shows what you saw.
 */
export function Board({
  pipelines,
  activePipelineSlug,
  deals,
  filtered,
  view,
  group,
  groupField,
  stage,
  status,
  today,
  winBackHref,
  admin = false,
  discovery = null,
  owners,
  lostReasons,
  editLostReasons,
  tableColumns,
  closedDays = 30,
}: {
  pipelines: PipelineInfo[];
  activePipelineSlug: string;
  deals: SerializedDeal[];
  /** Whether any filter is on. The board cannot tell an empty pipeline from a
   *  filter that matched nothing, and told both to clear a filter. */
  filtered: boolean;
  view: View;
  group: BoardGroup;
  /**
   * The own field `group` names, when it is one: a column per option
   * in its order, then Empty. A card dropped on another column sets the field
   * through the record page's own save (its checks, its refusal, its history
   * row); Empty clears it. The owner, brand and channel groupings stay read-only.
   */
  groupField?: BoardField;
  /** A stage slug the list is narrowed to, or null. */
  stage: string | null;
  /** The status filter: closed columns say "All time" under won or lost, "Last N days" otherwise. */
  status: "open" | "won" | "lost" | null;
  /** The business date: what "passed" and "this month" are measured from. */
  today: string;
  /** The Win-Back Hub, where lost deals are worked again; null while that page is off. */
  winBackHref: string | null;
  /** An admin may delete opportunities from the table. */
  admin?: boolean;
  /**
   * The leads at Discovery booked and Discovery sat (Bastian): the
   * board's first two columns, and their own group over the table and the
   * cards. Leads, not opportunities, so no value and no weight, and never in
   * a count or a total of the deals. Null while a filter they cannot answer
   * (a stage, a focus, a referral, won or lost) is on.
   */
  discovery?: DiscoveryInfo | null;
  /** Who an opportunity can be given to, for the table's Owner cell (Corwin). */
  owners?: { value: string; label: string }[];
  /** The instance's lost reasons for the lost dialog, and an admin's "Edit list…" (Anselm). */
  lostReasons?: LostReasonOption[];
  editLostReasons?: ReactNode;
  /** The table's columns as the person arranged them (Corwin). */
  tableColumns?: { hidden: readonly string[]; order: readonly string[]; widths: Readonly<Record<string, number>>; custom?: readonly { key: string; label: string }[] };
  /** How many days a won or lost deal stays on the board (`closed_on_board_days`). */
  closedDays?: number;
}) {
  const searchParams = useSearchParams();
  // What a card shows (Corwin): the board's Card fields, else all of its own.
  const cardFields = parseBoardFields(searchParams.get(BOARD_FIELDS_PARAM));
  const t = useTranslations("deals");
  const tc = useTranslations("common");
  const [pending, startTransition] = useTransition();
  const [moveDialog, checkMove] = useDealMoveCheck();
  const [lostDialog, askLost] = useLostReason(lostReasons, editLostReasons);
  const [fillDialog, askFill] = useRequiredFill("deal");
  const [dragged, setDragged] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, number>>({});
  // Optimistic stage overrides so drops feel instant.
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  // The same for a drop between an own field's columns: the value it now holds.
  const [fieldOverrides, setFieldOverrides] = useState<Record<string, string>>({});
  const [discoveryDialogs, actOn, discoveryPending] = useDiscoveryActs(discovery, today);
  const [draggedLead, setDraggedLead] = useState<string | null>(null);
  // Grouped by owner, brand or channel the columns come from the deals, so the leads sit out.
  const leadsOn = group === "stage" && discovery !== null;
  const lead = draggedLead ? discovery?.leads.find((l) => l.id === draggedLead) : undefined;
  const dropLead = (to: DiscoveryStage | StageInfo) => {
    setDragOverCol(null);
    setDraggedLead(null);
    if (!lead) return;
    const what = discoveryDrop(lead.status, to, discovery?.convertsAt);
    if (what) actOn(lead, what, typeof to === "string" ? to : undefined);
  };

  const pipeline = pipelines.find((p) => p.slug === activePipelineSlug);
  const stages = pipeline?.stages ?? [];
  const hues = stageHues(stages);

  const effectiveDeals = useMemo(
    () =>
      deals.map((held) => {
        const d = fieldOverrides[held.id] === undefined ? held : { ...held, group: fieldOverrides[held.id] };
        const overrideStageId = overrides[d.id];
        if (!overrideStageId || !pipeline) return d;
        const moved = pipeline.stages.find((s) => s.id === overrideStageId);
        if (!moved) return d;
        return {
          ...d,
          stageId: moved.id,
          stageName: moved.name,
          stageSlug: moved.slug,
          stagePosition: moved.position,
          stageIsWon: moved.isWon,
          stageIsLost: moved.isLost,
          stageProbability: moved.probability,
          stageAgeDays: 0,
          ageShown: false,
          attention: [],
          status: moved.isWon ? ("won" as const) : moved.isLost ? ("lost" as const) : ("open" as const),
        };
      }),
    [deals, overrides, fieldOverrides, pipeline],
  );
  // The stage filter narrows the list here rather than in the query, so the
  // strip over the table and the cards can still count every stage.
  const shown = useMemo(
    () => (stage ? effectiveDeals.filter((d) => d.stageSlug === stage) : effectiveDeals),
    [effectiveDeals, stage],
  );

  const columns = useMemo(() => {
    if (group === "stage") {
      return stages.map((s) => ({
        key: s.id,
        label: s.name,
        stage: s as StageInfo | null,
        droppable: false,
        deals: shown.filter((d) => d.stageId === s.id),
      }));
    }
    if (groupField) {
      const counts: Record<string, number> = {};
      for (const d of shown) counts[d.group ?? ""] = (counts[d.group ?? ""] ?? 0) + 1;
      return boardColumns(groupField, counts).map((c) => ({
        key: c.key,
        label: c.label,
        stage: null as StageInfo | null,
        droppable: c.droppable,
        deals: shown.filter((d) => (d.group ?? "") === c.key),
      }));
    }
    const keyOf = (d: SerializedDeal) =>
      group === "owner" ? (d.ownerName ?? "Unassigned") : group === "brand" ? d.brandName : d.contactSource;
    const keys = [...new Set(shown.map(keyOf))].sort();
    return keys.map((key) => ({
      key,
      // The column carries its own reading, so the header and anything else
      // labelling it cannot drift apart ("linkedin" under "LinkedIn").
      label:
        group === "source"
          ? tc(`sources.${key}`)
          : group === "owner" && key === "Unassigned"
            ? t("list.card.noOwner")
            : key,
      stage: null as StageInfo | null,
      droppable: false,
      deals: shown.filter((d) => keyOf(d) === key),
    }));
  }, [group, groupField, shown, stages, t, tc]);

  // The currency most of the board's money is in. Each column's bar measures
  // against it and skips a column holding only another: there is no rate here
  // to convert with, and a bar that silently added AED to USD would picture a
  // number nobody could reproduce.
  const primaryCurrency = useMemo(() => sumByCurrency(shown)[0]?.currency ?? null, [shown]);
  const columnValues = useMemo(() => {
    if (!primaryCurrency) return null;
    const values = columns.map((col) =>
      col.deals.reduce(
        (sum, d) => (d.currency === primaryCurrency && d.valueCentimes ? sum + Number(d.valueCentimes) : sum),
        0,
      ),
    );
    const max = Math.max(...values, 0);
    return max > 0 ? { values, max } : null;
  }, [columns, primaryCurrency]);

  const move = async (deal: SerializedDeal, toStageId: string) => {
    const targetStage = stages.find((s) => s.id === toStageId);
    const fromStage = stages.find((s) => s.id === deal.stageId);
    if (!pipeline || !targetStage || !fromStage || fromStage.id === targetStage.id) return;
    // The dialogs name the opportunity itself: a card's headline is its company, which two opportunities can share.
    const name = deal.title;
    // A skip, a close or a move back asks before anything moves; Cancel leaves
    // the card where it was. A loss asks once, its reason in the same dialog.
    const checked = targetStage.isLost
      ? await askLost({ name, from: fromStage.name, to: targetStage.name })
      : await checkMove(pipeline.stages, fromStage, targetStage, name);
    if (!checked) return;
    send(deal, toStageId, checked);
  };

  // The move itself, optimistic; also what a filled-in popup sends again.
  const send = (deal: SerializedDeal, toStageId: string, checked: { earlierMoveWasMistake?: boolean; lostReason?: string }) => {
    setOverrides((prev) => ({ ...prev, [deal.id]: toStageId }));
    startTransition(async () => {
      const result = await moveDealAction({ dealId: deal.id, toStageId, ...checked });
      // A win is the move a rep works for, and its card leaves for a column that
      // may be scrolled off, so the board says it once, after the save.
      if (result.ok && stages.find((s) => s.id === toStageId)?.isWon) {
        toast(t("page.journey.won", { name: deal.title }), { tone: "success" });
      }
      if (!result.ok) {
        setOverrides((prev) => {
          const next = { ...prev };
          delete next[deal.id];
          return next;
        });
        // A stage that needs a blank required field (Corwin): fill it in, then the move again.
        if (result.missing?.length) {
          void askFill({
            sentence: result.error ?? "",
            missing: result.missing,
            href: `/deals/${deal.id}`,
            save: (form) => updateDealAction(deal.id, {}, form),
          }).then((filled) => filled && send(deal, toStageId, checked));
        } else if (result.error) toast(result.error, { tone: "danger" });
      }
      // No refresh: the action's revalidation already redrew the board in its answer.
    });
  };

  // A drop between an own field's columns, optimistic as a stage move is; a
  // refusal (a required field emptied, an option withdrawn) puts the card back
  // and says why.
  const setField = (deal: SerializedDeal, field: string, value: string) => {
    setFieldOverrides((prev) => ({ ...prev, [deal.id]: value }));
    startTransition(async () => {
      const result = await setCustomFieldValueAction("deal", deal.id, field, value);
      if (result.error) {
        setFieldOverrides((prev) => {
          const next = { ...prev };
          delete next[deal.id];
          return next;
        });
        toast(result.error, { tone: "danger" });
      }
    });
  };

  const onDrop = (columnKey: string) => {
    const target = stages.find((s) => s.id === columnKey);
    if (lead && target) return dropLead(target);
    setDragOverCol(null);
    if (dragged && groupField) {
      const deal = effectiveDeals.find((d) => d.id === dragged);
      setDragged(null);
      if (deal && (deal.group ?? "") !== columnKey && columns.find((c) => c.key === columnKey)?.droppable) setField(deal, groupField.key, columnKey);
      return;
    }
    if (!dragged || group !== "stage") return;
    const deal = effectiveDeals.find((d) => d.id === dragged);
    setDragged(null);
    if (deal && deal.stageId !== columnKey) void move(deal, columnKey);
  };

  const stageHref = (slug: string | null) => {
    const next = new URLSearchParams(searchParams.toString());
    if (slug) next.set("stage", slug);
    else next.delete("stage");
    const query = next.toString();
    return query ? `/deals?${query}` : "/deals";
  };

  const empty = <BoardEmpty filtered={filtered} pipelineSlug={activePipelineSlug} />;
  const closedNote = status === "won" || status === "lost" ? t("list.board.allTime") : t("list.board.recent", { days: closedDays });
  const terminal = stages.filter((s) => s.isWon || s.isLost);
  // The stage map over the board: every column it draws, in its order, with the count its head shows.
  const mapItems: MapItem[] = [
    ...(leadsOn
      ? Object.keys(discovery!.labels).map((stage) => ({
          key: stage,
          label: discovery!.labels[stage] ?? stage,
          count: discovery!.leads.filter((l) => l.status === stage).length,
          tone: `tag tag-${leadStatusTone(stage)}`,
        }))
      : []),
    ...columns.map((col) => ({
      key: col.key,
      label: col.label,
      count: col.deals.length,
      tone: col.stage ? `tag tag-${hues.get(col.stage.id)}` : "bg-card text-muted-foreground",
    })),
  ];

  return (
    <div className={cx("flex min-w-0 flex-col", styles.boardHost)}>
      {view !== "board" ? (
        <>
          {discovery ? <DiscoveryGroup info={discovery} today={today} onAct={actOn} /> : null}
          <StageStrip stages={stages} deals={effectiveDeals} current={stage} hrefFor={stageHref} />
          {view === "table" ? (
            <DealTable deals={shown} today={today} empty={empty} stages={stages} onMove={move} admin={admin} owners={owners} columns={tableColumns} askLost={askLost} custom={tableColumns?.custom} />
          ) : (
            <DealCards deals={shown} today={today} empty={empty} stages={stages} onMove={move} />
          )}
        </>
      ) : columns.length === 0 || (shown.length === 0 && !(leadsOn && discovery!.leads.length > 0)) ? (
        // Grouped by owner, brand or channel the columns come from the deals
        // themselves, so no match used to draw nothing at all.
        empty
      ) : (
        <BoardScroller items={mapItems} dragging={Boolean(dragged || draggedLead)}>
          {leadsOn
            ? Object.keys(discovery!.labels).map((stage) => {
                const rows = discovery!.leads.filter((l) => l.status === stage);
                const visible = expanded[stage] ?? PAGE_SIZE;
                return (
                  <section
                    key={stage}
                    aria-label={discovery!.labels[stage]}
                    data-discovery-column={stage}
                    data-col={stage}
                    tabIndex={-1}
                    className={cx(styles.column, styles.leadColumn, dragOverCol === stage && "drag-over")}
                    onDragOver={(e) => {
                      if (!lead || lead.status === stage) return;
                      e.preventDefault();
                      setDragOverCol(stage);
                    }}
                    onDragLeave={() => setDragOverCol((c) => (c === stage ? null : c))}
                    onDrop={() => dropLead(stage)}
                  >
                    <header className={cx("px-3 pt-2.5 pb-2.5", styles.headActions)}>
                      <h3 className="flex min-w-0 items-start gap-2 text-sm leading-snug font-semibold">
                        <LeadColumnTitle stage={stage} stages={discovery!.stages}>
                          <span title={discovery!.labels[stage]} className="min-w-0 truncate text-foreground">
                            {discovery!.labels[stage]}
                          </span>
                        </LeadColumnTitle>
                        <span className={cx("mt-px rounded-full px-1.5 py-0.5 text-xs leading-none font-medium tabular-nums tag", `tag-${leadStatusTone(stage)}`)}>
                          {rows.length}
                        </span>
                      </h3>
                      {/* Where the deal columns carry money: these are leads, so they say so instead. */}
                      <p className="mt-0.5 min-h-8 text-xs text-muted-foreground">
                        {t(discovery!.convertsAt.includes(stage) ? "list.discovery.satNote" : "list.discovery.bookedNote")}
                      </p>
                    </header>
                    <div className="flex min-h-24 flex-1 flex-col gap-2 px-2 pb-2">
                      {rows.length === 0 ? <p className={styles.emptyColumn}>{t("emptyColumn")}</p> : null}
                      {rows.slice(0, visible).map((l) => (
                        <DiscoveryCard
                          key={l.id}
                          lead={l}
                          labels={discovery!.labels}
                          convertsAt={discovery!.convertsAt}
                          today={today}
                          onAct={actOn}
                          isDragging={draggedLead === l.id}
                          onDragStart={() => setDraggedLead(l.id)}
                          onDragEnd={() => {
                            setDraggedLead(null);
                            setDragOverCol(null);
                          }}
                        />
                      ))}
                      {rows.length > visible ? (
                        <button
                          type="button"
                          onClick={() => setExpanded((prev) => ({ ...prev, [stage]: visible + PAGE_SIZE }))}
                          className="fx-press rounded-lg py-1.5 text-xs font-medium text-muted-foreground hover:bg-card hover:text-accent-700"
                        >
                          {tc("showMore", { count: Math.min(PAGE_SIZE, rows.length - visible) })}
                        </button>
                      ) : null}
                    </div>
                  </section>
                );
              })
            : null}
          {columns.map((col, index) => {
            const visible = expanded[col.key] ?? PAGE_SIZE;
            const totals = totalsOf(col.deals);
            const weighted = col.stage && !col.stage.isWon && !col.stage.isLost ? weightedOf(col.deals) : [];
            const closed = col.stage?.isWon || col.stage?.isLost;
            return (
              <section
                key={col.key}
                aria-label={col.label}
                data-col={col.key}
                tabIndex={-1}
                className={cx(styles.column, dragOverCol === col.key && (group === "stage" || col.droppable) && "drag-over")}
                onDragOver={(e) => {
                  // An own field's column takes a deal card when the field lets it (not an archived option).
                  if (groupField && col.droppable && dragged) {
                    e.preventDefault();
                    setDragOverCol(col.key);
                    return;
                  }
                  if (group !== "stage") return;
                  // A lead lands only on an open stage: Qualify from there, or "sat first".
                  if (lead && (!col.stage || col.stage.isWon || col.stage.isLost)) return;
                  e.preventDefault();
                  setDragOverCol(col.key);
                }}
                onDragLeave={() => setDragOverCol((c) => (c === col.key ? null : c))}
                onDrop={() => onDrop(col.key)}
              >
                <header className={cx("relative px-3 pt-2.5 pb-2.5", styles.headActions)}>
                  <h3 className="flex min-w-0 items-start gap-2 text-sm leading-snug font-semibold">
                    <span
                      title={col.label}
                      className={cx(
                        "min-w-0 truncate",
                        col.stage?.isWon ? "text-success-700" : col.stage?.isLost ? "text-danger-700" : "text-foreground",
                      )}
                    >
                      {col.label}
                    </span>
                    {/* Grouped by stage, the count wears the stage's hue, as its chips do in the table. */}
                    <span className={cx("mt-px rounded-full px-1.5 py-0.5 text-xs leading-none font-medium tabular-nums", col.stage ? `tag tag-${hues.get(col.stage.id)}` : "bg-card text-muted-foreground")}>
                      {col.deals.length}
                    </span>
                    {admin && col.stage && !closed ? <StageRoleMenu stage={col.stage} /> : null}
                    {admin && col.stage && closed ? <ClosedColumnMenu stage={col.stage} closedDays={closedDays} /> : null}
                  </h3>
                  {/* Room for two lines of money, so the first cards of every column
                      start level; the stage's weight sits beside the value it weighs,
                      which leaves the stage's name the head's whole width. */}
                  <div className="mt-0.5 flex min-h-8 items-start justify-between gap-2 text-xs tabular-nums">
                    <div className="min-w-0">
                      {totals.length > 0 ? <p className="font-medium text-foreground">{totals.join(" · ")}</p> : null}
                      {weighted.length > 0 ? (
                        <p className="text-muted-foreground">{t("list.board.weighted", { value: weighted.join(" · ") })}</p>
                      ) : null}
                      {closed ? (
                        <p className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
                          {closedNote}
                          {col.stage?.isLost && winBackHref ? (
                            <Link href={winBackHref} className="inline-flex items-center gap-0.5 font-medium text-accent-700 hover:underline">
                              {t("list.board.winBack")}
                              <ArrowUpRight size={12} aria-hidden />
                            </Link>
                          ) : null}
                        </p>
                      ) : null}
                    </div>
                    {col.stage && !closed && col.stage.probability !== null ? (
                      <span className="shrink-0 text-muted-foreground" title={t("list.board.weightTitle", { pct: col.stage.probability })}>
                        {col.stage.probability}%
                      </span>
                    ) : null}
                  </div>
                  {columnValues && (columnValues.values[index] ?? 0) > 0 ? (
                    // Two pixels of the pipeline's shape: which columns are fat
                    // and which are thin, without reading a number. They sit on
                    // the head's lower edge, so they cost the head no height.
                    <div className="absolute inset-x-3 bottom-0 h-0.5 overflow-hidden rounded-full bg-foreground/[0.07]" title={primaryCurrency ?? undefined}>
                      <div
                        className="h-full rounded-full bg-[var(--fx-accent)]"
                        style={{ width: `${barFraction(columnValues.values[index] ?? 0, columnValues.max) * 100}%` }}
                      />
                    </div>
                  ) : null}
                </header>

                <div className="flex min-h-24 flex-1 flex-col gap-2 px-2 pb-2">
                  {col.deals.length === 0 ? <p className={styles.emptyColumn}>{t("emptyColumn")}</p> : null}
                  {col.deals.slice(0, visible).map((deal) => (
                    <DealCard
                      key={deal.id}
                      deal={deal}
                      fields={cardFields}
                      today={today}
                      stages={stages}
                      onMove={move}
                      draggable={group === "stage" || Boolean(groupField)}
                      isDragging={dragged === deal.id}
                      onDragStart={() => setDragged(deal.id)}
                      onDragEnd={() => {
                        setDragged(null);
                        setDragOverCol(null);
                      }}
                    />
                  ))}
                  {col.deals.length > visible ? (
                    <button
                      type="button"
                      onClick={() => setExpanded((prev) => ({ ...prev, [col.key]: visible + PAGE_SIZE }))}
                      className="fx-press rounded-lg py-1.5 text-xs font-medium text-muted-foreground hover:bg-card hover:text-accent-700"
                    >
                      {tc("showMore", { count: Math.min(PAGE_SIZE, col.deals.length - visible) })}
                    </button>
                  ) : null}
                </div>
              </section>
            );
          })}
        </BoardScroller>
      )}

      {/* While a card is in the air, the two outcomes wait at the foot of the
          screen: closing a deal never needs the board scrolled to its last
          columns mid-drag. Both floating pieces go to <body>: the page's
          entrance leaves a transform on an ancestor, and a transform turns
          `position: fixed` into "fixed to that box", far below the fold. Both
          only exist after a drag or a move has started, so never on the server. */}
      {(dragged && group === "stage" && terminal.length > 0) || pending || discoveryPending
        ? createPortal(
            <>
              {dragged && group === "stage" ? (
                <div className={styles.dropBar} data-drop-bar>
                  {terminal.map((s) => (
                    <div
                      key={s.id}
                      className={cx(styles.dropZone, s.isWon ? styles.dropWon : styles.dropLost, dragOverCol === s.id && styles.dropOver)}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDragOverCol(s.id);
                      }}
                      onDragLeave={() => setDragOverCol((c) => (c === s.id ? null : c))}
                      onDrop={() => onDrop(s.id)}
                    >
                      {s.isWon ? <Trophy size={16} aria-hidden /> : <XCircle size={16} aria-hidden />}
                      {t("list.board.dropTo", { stage: s.name })}
                    </div>
                  ))}
                </div>
              ) : null}
              {pending || discoveryPending ? (
                <div className="pointer-events-none fixed right-4 bottom-4 z-40 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground shadow-lg v9:bg-[var(--fx-ink)] v9:text-[var(--fx-surface)]">
                  {tc("saving")}
                </div>
              ) : null}
            </>,
            document.body,
          )
        : null}
      {moveDialog}
      {lostDialog}
      {fillDialog}
      {discoveryDialogs}
    </div>
  );
}

function DealCard({
  deal,
  fields,
  today,
  stages,
  onMove,
  draggable,
  isDragging,
  onDragStart,
  onDragEnd,
}: {
  deal: SerializedDeal;
  /** The Card fields picked in the board's Edit, in order; null for the card as it always was. */
  fields: string[] | null;
  today: string;
  stages: StageInfo[];
  onMove: (deal: SerializedDeal, stageId: string) => void;
  draggable: boolean;
  isDragging: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const t = useTranslations("deals.list.card");
  const company = deal.companyName;
  const has = (key: string) => !fields || fields.includes(key);
  const custom = fields ? fields.flatMap((key) => deal.custom.filter((f) => f.key === key)) : deal.custom;
  return (
    <article
      draggable={draggable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      className={cx(
        // `row-host`: the name's link is stretched over the whole card
        // (globals.css), so the card opens from anywhere on it.
        "fx-card row-host board-card group relative p-3 motion-safe:hover:-translate-y-0.5 hover:border-primary/15 hover:shadow-md",
        draggable && "cursor-grab active:cursor-grabbing",
        isDragging && "dragging",
      )}
    >
      <div className="flex items-start gap-2.5">
        <CompanyMark name={company ?? deal.title} image={deal.companyLogo} size="sm" />
        <div className="min-w-0 flex-1">
          <Link
            href={`/deals/${deal.id}`}
            // Not draggable itself, so a drag that starts on the stretched
            // link picks up the card rather than the URL.
            draggable={false}
            title={deal.title}
            // Two lines before it is cut, so a narrow column keeps the whole name.
            className="row-link line-clamp-2 text-sm leading-snug font-semibold break-words text-foreground group-hover:text-accent-700"
          >
            {company ?? deal.title}
          </Link>
          <p className="mt-0.5 line-clamp-2 text-xs leading-snug text-muted-foreground">
            {company ? titleAfterCompany(deal.title, company) : deal.contactName}
          </p>
        </div>
      </div>
      {has("value") || has("expectedClose") ? (
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          {has("value") ? (
            <span className={cx("text-sm font-semibold tabular-nums", !deal.valueCentimes && "font-normal text-muted-foreground")}>
              {deal.valueCentimes ? formatCentimes(deal.valueCentimes, deal.currency) : t("noValue")}
            </span>
          ) : null}
          {has("expectedClose") ? (
            <>
              <CloseDate deal={deal} today={today} />
              <Outcome deal={deal} today={today} />
            </>
          ) : null}
        </div>
      ) : null}
      {/* Its own fields marked "on the list", as facts (Corwin): the empty ones are left off a card this small. */}
      {custom.length > 0 ? (
        <dl className="mt-1.5 grid gap-0.5 text-xs">
          {custom.map((fact) => (
            <div key={fact.label} className="flex min-w-0 items-baseline gap-1.5">
              <dt className="shrink-0 text-muted-foreground">{fact.label}</dt>
              <dd className="min-w-0 truncate" title={fact.value}>{fact.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {(has("health") && deal.status === "open" && (deal.ageShown || deal.cold || deal.warm)) || deal.testRecord ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
          {has("health") ? (
            <>
              <StageAge deal={deal} />
              <Warmth deal={deal} />
            </>
          ) : null}
          {deal.testRecord ? <TestBadge /> : null}
        </div>
      ) : null}
      {deal.status === "lost" && deal.lostReason ? (
        <p className="mt-1.5 line-clamp-2 text-xs text-muted-foreground">{deal.lostReason}</p>
      ) : null}
      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-border/70 pt-2">
        {has("contact") ? (
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground" title={t("contactTitle", { name: deal.contactName })}>
            <Avatar name={deal.contactName} image={deal.contactPhoto} hue={personHue(deal.contactId)} person={deal.contactId} size="xs" />
            <span className="truncate">{deal.contactName}</span>
          </span>
        ) : <span />}
        <span className="flex shrink-0 items-center gap-1">
          <MoveMenu deal={deal} stages={stages} onMove={onMove} />
          <OwnerFace deal={deal} />
        </span>
      </div>
    </article>
  );
}

/**
 * The stages above the table and the cards: each one's count, value and
 * weight, one press narrowing the list to it. The board's columns say the
 * same, so the board does not draw it.
 */
function StageStrip({
  stages,
  deals,
  current,
  hrefFor,
}: {
  stages: StageInfo[];
  deals: SerializedDeal[];
  current: string | null;
  hrefFor: (slug: string | null) => string;
}) {
  const t = useTranslations("deals.list.strip");
  const buckets = [
    { slug: null, name: t("all"), probability: null, rows: deals, closed: false },
    ...stages.map((s) => ({
      slug: s.slug,
      name: s.name,
      probability: s.isWon || s.isLost ? null : s.probability,
      rows: deals.filter((d) => d.stageId === s.id),
      closed: s.isWon || s.isLost,
      tone: s.isWon ? "text-success-700" : s.isLost ? "text-danger-700" : undefined,
    })),
  ];
  return (
    <nav aria-label={t("label")} className={cx("fx-card mb-4", styles.strip)}>
      {buckets.map((b) => {
        const on = (b.slug ?? null) === current;
        const totals = totalsOf(b.rows);
        return (
          <Link
            key={b.slug ?? "all"}
            href={hrefFor(on ? null : b.slug)}
            scroll={false}
            aria-current={on ? "true" : undefined}
            className={styles.bucket}
          >
            <span title={b.name} className={cx("block truncate text-xs leading-tight font-medium", "tone" in b ? b.tone : undefined)}>{b.name}</span>
            <span className="mt-1 flex items-baseline justify-between gap-2">
              <span className="text-lg font-semibold tracking-tight tabular-nums">{b.rows.length}</span>
              {b.probability !== null ? <span className="text-xs text-muted-foreground tabular-nums">{b.probability}%</span> : null}
            </span>
            {totals.map((line) => (
              <span key={line} className="block truncate text-xs text-muted-foreground tabular-nums">
                {line}
              </span>
            ))}
          </Link>
        );
      })}
    </nav>
  );
}

/**
 * The board with nothing on it, which is two different nothings: a pipeline
 * nobody has sold into yet, and filters that matched nothing. Each gets its
 * own words and its own way forward.
 */
function BoardEmpty({ filtered, pipelineSlug }: { filtered: boolean; pipelineSlug: string }) {
  const t = useTranslations("deals");
  if (!filtered) {
    return (
      <EmptyState
        title={t("boardEmpty")}
        hint={t("boardEmptyHint")}
        action={<LinkButton href="/leads">{t("boardEmptyAction")}</LinkButton>}
      />
    );
  }
  return (
    <EmptyState
      filtered
      title={t("noDealsMatch")}
      hint={t("noDealsMatchHint")}
      action={
        pipelineSlug ? (
          <LinkButton href={`/deals?pipeline=${encodeURIComponent(pipelineSlug)}`}>{t("clearFilters")}</LinkButton>
        ) : undefined
      }
    />
  );
}

/** A lead column's title, with the stage's own ⋯ for an admin (PROC-14): "Worked on the Opportunities board" is there to untick. */
function LeadColumnTitle({ stage, stages, children }: { stage: string; stages?: LeadStage[]; children: ReactNode }) {
  const row = stages?.find((s) => s.key === stage);
  return row && stages ? (
    <LeadStageHead stage={row} stages={stages}>
      {children}
    </LeadStageHead>
  ) : (
    <>{children}</>
  );
}
