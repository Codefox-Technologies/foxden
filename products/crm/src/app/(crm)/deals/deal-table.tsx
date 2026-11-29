"use client";

import Link from "next/link";
import { useMemo, useState, useTransition, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Trash2 } from "lucide-react";
import { useConfirm } from "@brand/react/Dialog";
import { buttonClass } from "@brand/react/controls";
import { toast, toastError } from "@brand/react/Toaster";
import { formatCentimes } from "@/common/money";
import { Badge, NoValue, Table, Td, Th, WarmthBadge, cx, formatDate, formatDateTime, stageHues, timeAgo } from "@/components/ui";
import { Avatar } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { CompanyMark } from "@/components/company-mark";
import { TestBadge } from "@/components/test-record";
import { weightedCentimes } from "@/modules/deals/board-focus";
import { assignDealOwnerAction, bulkAssignDealsAction, bulkDeleteDealsAction, bulkMoveDealsAction, patchDealFieldAction } from "./actions";
import { announceBulk, BulkMenu } from "@/components/bulk-menu";
import { CellEdit } from "@/components/cell-edit";
import { OrderedRow } from "@/components/list-columns";
import { columnsShown } from "@/modules/settings/columns";
import { TotalsCell, TotalsProvider } from "@/components/column-totals";
import { CALC_PARAM, DEAL_TOTAL_COLUMNS, dealTotals, parseCalcParam } from "@/modules/totals/calc";
import { daysUntil, MoveMenu, Outcome, OwnerFace, type StageInfo } from "./deal-bits";
import { titleAfterCompany, type SerializedDeal } from "./deal-row";
import { type SortKey, dealSortParam, sortDeals } from "./sort";
import styles from "./opportunities.module.css";

const DEAL_KINDS = Object.fromEntries(Object.entries(DEAL_TOTAL_COLUMNS).map(([key, c]) => [key, c.kind]));

/** Rows the table and the cards start with, and grow by. */
export const ROW_PAGE = 50;

/**
 * The tail of a locally paged list. The set is already here, capped by the
 * page's query, so this is a slice, not a query: a nine-hundred-deal pipeline
 * no longer ships nine hundred rows of eight cells on the first paint.
 */
export function ShowMore({ shown, total, onMore }: { shown: number; total: number; onMore: () => void }) {
  const tc = useTranslations("common");
  const t = useTranslations("deals");
  if (total <= shown) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 pt-3 text-xs text-muted-foreground">
      <span className="tabular-nums">{t("showingRows", { shown, total })}</span>
      <button
        type="button"
        onClick={onMore}
        className="inline-flex h-8 items-center fx-press rounded-lg border border-border px-3 font-medium hover:border-accent-300 hover:text-accent-700"
      >
        {tc("showMore", { count: Math.min(ROW_PAGE, total - shown) })}
      </button>
    </div>
  );
}

/**
 * The table view. A checkbox per row selects opportunities to assign or move
 * together, each through its single action's service; an admin also
 * gets Delete selected (Bastian: a test opportunity skews the count),
 * asked in a dialog.
 */
export function DealTable({
  deals,
  today,
  empty,
  stages,
  onMove,
  admin = false,
  owners,
  columns,
  askLost,
  custom = [],
}: {
  deals: SerializedDeal[];
  today: string;
  empty: ReactNode;
  stages: StageInfo[];
  onMove: (deal: SerializedDeal, stageId: string) => void;
  admin?: boolean;
  /** Who the Owner cell offers; absent, the cells only read (Corwin). */
  owners?: { value: string; label: string }[];
  /** The person's columns (Corwin): the ones hidden (theirs and the team's), their order and dragged widths. */
  columns?: { hidden: readonly string[]; order: readonly string[]; widths: Readonly<Record<string, number>> };
  /** The board's "Close it as lost?" dialog, asked once for a bulk move to a lost stage. */
  askLost?: (move: { name: string; from: string; to: string }) => Promise<{ lostReason?: string } | null>;
  /** The opportunity's own fields shown as columns, as `cf.<key>`; each deal's `cells` draw them. */
  custom?: readonly { key: string; label: string }[];
}) {
  const shows = columnsShown(columns?.hidden ?? [], "deals");
  const order = columns?.order ?? [];
  const t = useTranslations("deals");
  const tc = useTranslations("common");
  const tm = useTranslations("record.menu");
  const confirm = useConfirm();
  // In the address, so a saved view keeps it (Corwin). replaceState
  // updates useSearchParams without a server round trip: the rows are all here.
  const search = useSearchParams();
  const [sortKey, sortDir] = [search.get("sort"), search.get("dir")];
  const sort = useMemo(() => dealSortParam(sortKey, sortDir), [sortKey, sortDir]);
  const setSort = (next: { key: SortKey; dir: "asc" | "desc" }) => {
    const params = new URLSearchParams(search);
    params.set("sort", next.key);
    params.set("dir", next.dir);
    window.history.replaceState(null, "", `?${params}`);
  };
  const [shown, setShown] = useState(ROW_PAGE);
  const hues = stageHues(stages);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, startTransition] = useTransition();
  const sorted = useMemo(() => sortDeals(deals, sort), [deals, sort]);
  // The totals under the table (Corwin): over every opportunity the
  // filters keep, not the rows shown so far; the choice is the address's.
  const calc = search.get(CALC_PARAM);
  const totals = useMemo(() => dealTotals(deals, parseCalcParam(calc)), [deals, calc]);
  if (sorted.length === 0) return <>{empty}</>;

  const visibleIds = sorted.slice(0, shown).map((d) => d.id);
  const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));
  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const remove = () =>
    void confirm({
      title: t("list.table.bulkDeleteTitle", { count: selected.size }),
      message: tm("deleteDealMessage"),
      confirmLabel: t("list.table.bulkDelete"),
    }).then((yes) => {
      if (!yes) return;
      const ids = [...selected];
      startTransition(async () => {
        try {
          const result = await bulkDeleteDealsAction(ids);
          if (result.deleted) toast(t("list.table.bulkDeleted", { count: result.deleted }), { tone: "success" });
          if (result.kept) {
            toast(t("list.table.bulkKept", { count: result.kept }), { tone: "danger", description: result.reasons.join(" ") });
          }
        } catch (error) {
          toastError(t("list.table.bulkDeleteFailed"), error);
        }
        setSelected(new Set());
      });
    });

  // Assign to… and Move to stage…: "3 moved, 1 refused", with why.
  const bulk = (run: (ids: string[]) => ReturnType<typeof bulkMoveDealsAction>, done: (count: number) => string) => {
    const ids = [...selected];
    startTransition(async () => {
      announceBulk(await run(ids), { done, refused: (count) => t("list.table.bulkRefused", { count }) });
      setSelected(new Set());
    });
  };
  const bulkMove = async (stageId: string) => {
    const stage = stages.find((s) => s.id === stageId);
    if (!stage) return;
    let checked: { lostReason?: string } | null = {};
    if (stage.isLost && askLost) {
      const from = [...new Set(deals.filter((d) => selected.has(d.id)).map((d) => d.stageName))].join(" / ");
      checked = await askLost({ name: t("list.table.bulkLostName", { count: selected.size }), from, to: stage.name });
    }
    if (checked) bulk((ids) => bulkMoveDealsAction(ids, stageId, checked.lostReason), (count) => t("list.table.bulkMoved", { count }));
  };

  const heading = (key: SortKey, label: string) => {
    const active = sort?.key === key;
    return (
      <button
        type="button"
        // First click ascends, matching SortableTh on every other list.
        onClick={() => setSort({ key, dir: active && sort.dir === "asc" ? "desc" : "asc" })}
        aria-label={label}
        className="inline-flex items-center gap-1 hover:text-foreground"
      >
        {label}
        <span aria-hidden className="sort-mark">
          {active ? (sort.dir === "asc" ? "▲" : "▼") : "↕"}
        </span>
      </button>
    );
  };
  const ariaSort = (key: SortKey) => (sort?.key === key ? (sort.dir === "asc" ? "ascending" : "descending") : "none");

  return (
    <>
      {selected.size > 0 ? (
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card/80 p-3">
          <span className="text-sm font-medium">{t("list.table.selected", { count: selected.size })}</span>
          {owners ? (
            <BulkMenu
              label={t("list.table.bulkAssign")}
              disabled={pending}
              options={[{ value: "", label: t("list.table.bulkUnassign") }, ...owners]}
              onPick={(owner) => bulk((ids) => bulkAssignDealsAction(ids, owner), (count) => t("list.table.bulkAssigned", { count }))}
            />
          ) : null}
          <BulkMenu
            label={t("list.table.bulkMove")}
            disabled={pending}
            options={stages.map((s) => ({ value: s.id, label: s.name, danger: s.isLost }))}
            onPick={(stageId) => void bulkMove(stageId)}
          />
          {admin ? (
            <button type="button" onClick={remove} disabled={pending} className={buttonClass()}>
              <Trash2 className="size-4" aria-hidden />
              {t("list.table.bulkDelete")}
            </button>
          ) : null}
        </div>
      ) : null}
      <TotalsProvider value={{ kinds: DEAL_KINDS, results: totals, shallow: true }}>
      <div className="fit-screen"><Table className={styles.table} wide={custom.length}>
        <thead>
          <OrderedRow head order={order} widths={columns?.widths}>
            <Th className={cx(styles.selection, "fx-col-tick")}>
              <input
                type="checkbox"
                className="size-4"
                aria-label={t("list.table.selectAll")}
                checked={allSelected}
                onChange={() => setSelected(allSelected ? new Set() : new Set(visibleIds))}
              />
            </Th>
            <Th className={cx(styles.identity, "fx-col-name")} aria-sort={ariaSort("company")}>
              {heading("company", t("list.table.opportunity"))}
              <small>{t("table.contact")}</small>
            </Th>
            {shows("stage") && (
              <Th data-col="stage" className={styles.stage} aria-sort={ariaSort("stage")}>
                {heading("stage", t("table.stage"))}
                <small>{t("list.table.inStage")}</small>
              </Th>
            )}
            {shows("value") && (
              <Th data-col="value" className={styles.value} aria-sort={ariaSort("value")}>
                {heading("value", t("table.value"))}
                <small>{t("list.table.weighted")}</small>
              </Th>
            )}
            {shows("expectedClose") && (
              <Th data-col="expectedClose" className={styles.close} aria-sort={ariaSort("expectedClose")}>
                {heading("expectedClose", t("table.expectedClose"))}
              </Th>
            )}
            {shows("owner") && (
              <Th data-col="owner" className={styles.owner} aria-sort={ariaSort("owner")}>
                {heading("owner", t("table.owner"))}
              </Th>
            )}
            {shows("lastActivity") && (
              <Th data-col="lastActivity" className={styles.activity} aria-sort={ariaSort("lastActivity")}>
                {heading("lastActivity", t("table.lastActivity"))}
                <small>{t("table.health")}</small>
              </Th>
            )}
            {custom.map((c) => (
              <Th key={c.key} data-col={c.key} className={styles.custom} aria-sort={ariaSort(c.key as SortKey)}>
                {heading(c.key as SortKey, c.label)}
              </Th>
            ))}
            <Th className={styles.actions}>
              <span className="sr-only">{t("list.card.move")}</span>
            </Th>
          </OrderedRow>
        </thead>
        <tbody>
          {sorted.slice(0, shown).map((deal) => {
            const open = deal.status === "open";
            const weighted =
              open && deal.valueCentimes && deal.stageProbability !== null
                ? formatCentimes(weightedCentimes(BigInt(deal.valueCentimes), deal.stageProbability), deal.currency)
                : null;
            const until = deal.expectedClose ? daysUntil(deal.expectedClose, today) : null;
            return (
              <OrderedRow key={deal.id} order={order} aria-selected={selected.has(deal.id)}>
                <Td className={cx(styles.selection, "fx-col-tick")}>
                  <input
                    type="checkbox"
                    className="size-4"
                    aria-label={deal.title}
                    checked={selected.has(deal.id)}
                    onChange={() => toggle(deal.id)}
                  />
                </Td>
                <Td className={cx(styles.identity, "fx-col-name")}>
                  <div className="flex items-center gap-3">
                    <CompanyMark name={deal.companyName ?? deal.title} image={deal.companyLogo} size="md" />
                    <div className="min-w-0">
                      {/* The test badge rides the name's line; an empty title
                          line takes no room, and the row keeps its height
                          (opportunities.module.css). */}
                      <div className="flex items-center gap-1.5">
                        <Link href={`/deals/${deal.id}`} title={deal.title} className="row-link min-w-0 truncate font-semibold hover:text-accent-700">
                          {deal.companyName ?? deal.title}
                        </Link>
                        {deal.testRecord ? <TestBadge /> : null}
                      </div>
                      <p className={cx("fx-cell-sub", styles.detail)}>{deal.companyName ? titleAfterCompany(deal.title, deal.companyName) : null}</p>
                      <p className={cx(styles.detail, styles.person)}>
                        <Avatar name={deal.contactName} image={deal.contactPhoto} hue={personHue(deal.contactId)} person={deal.contactId} size="xs" />
                        <Link href={`/contacts/${deal.contactId}`} className="truncate hover:text-accent-700">
                          {deal.contactName}
                        </Link>
                      </p>
                    </div>
                  </div>
                </Td>
                {shows("stage") && <Td data-col="stage" className={styles.stage}>
                  <Badge tone={hues.get(deal.stageId) ?? "neutral"} className="fx-chip-dot" title={deal.stageName}>
                    {deal.stageName}
                  </Badge>
                  {open ? (
                    <p className={cx(styles.detail, deal.attention.includes("stuck") && styles.warn)}>
                      {t("daysInStage", { count: deal.stageAgeDays })}
                    </p>
                  ) : (
                    <p className={styles.detail}>
                      <Outcome deal={deal} today={today} />
                    </p>
                  )}
                </Td>}
                {shows("value") && <Td data-col="value" className={styles.value}>
                  <CellEdit
                    value={deal.valueCentimes ? (Number(deal.valueCentimes) / 100).toString() : ""}
                    label={`${t("table.value")} (${deal.currency})`}
                    action={(v) => patchDealFieldAction(deal.id, "value", v)}
                  >
                    <span className="font-medium tabular-nums">
                      {deal.valueCentimes ? formatCentimes(deal.valueCentimes, deal.currency) : <NoValue />}
                    </span>
                  </CellEdit>
                  {weighted ? (
                    <p className={styles.detail} title={t("list.board.weightTitle", { pct: deal.stageProbability ?? 0 })}>
                      {weighted} · {deal.stageProbability}%
                    </p>
                  ) : null}
                </Td>}
                {shows("expectedClose") && <Td data-col="expectedClose" className={styles.close}>
                  <CellEdit value={deal.expectedClose} label={t("table.expectedClose")} inputType="date" action={(v) => patchDealFieldAction(deal.id, "expectedClose", v)}>
                    {deal.expectedClose ? <span className="tabular-nums">{formatDate(deal.expectedClose)}</span> : <NoValue />}
                  </CellEdit>
                  {deal.expectedClose && open && until !== null ? (
                    <p
                      className={cx(
                        styles.detail,
                        until < 0 ? styles.danger : deal.expectedClose.slice(0, 7) === today.slice(0, 7) ? styles.accent : undefined,
                      )}
                    >
                      {until < 0 ? t("list.table.late", { count: -until }) : until === 0 ? t("list.table.today") : t("list.table.inDays", { count: until })}
                    </p>
                  ) : null}
                </Td>}
                {shows("owner") && <Td data-col="owner" className={styles.owner} title={deal.ownerName ?? undefined}>
                  {owners ? (
                    <CellEdit value={deal.ownerId} label={t("table.owner")} options={owners} action={(v) => assignDealOwnerAction(deal.id, v)}>
                      <span className="flex min-w-0 items-center gap-2">
                        <OwnerFace deal={deal} />
                        <span className={cx("truncate", !deal.ownerName && "text-muted-foreground")}>{deal.ownerName ?? t("list.card.noOwner")}</span>
                      </span>
                    </CellEdit>
                  ) : (
                    <span className="flex min-w-0 items-center gap-2">
                      <OwnerFace deal={deal} />
                      <span className={cx("truncate", !deal.ownerName && "text-muted-foreground")}>{deal.ownerName ?? t("list.card.noOwner")}</span>
                    </span>
                  )}
                </Td>}
                {shows("lastActivity") && <Td data-col="lastActivity" className={styles.activity}>
                  {/* Hydrates against a clock that has moved on: see timeAgo in components/ui.tsx. */}
                  <span title={formatDateTime(deal.lastActivityAt)} suppressHydrationWarning>
                    {timeAgo(deal.lastActivityAt)}
                  </span>
                  {open ? (
                    <div className="mt-1">
                      <WarmthBadge
                        score={deal.warmthScore}
                        band={deal.warm ? "warm" : deal.cold ? "cold" : "cooling"}
                        idleDays={deal.idleDays}
                        labels={{
                          warm: tc("warmth.warm"),
                          cooling: tc("warmth.cooling"),
                          cold: tc("warmth.cold"),
                          idle: tc("warmth.idleDays", { count: deal.idleDays }),
                        }}
                      />
                    </div>
                  ) : null}
                </Td>}
                {custom.map((c) => (
                  <Td key={c.key} data-col={c.key} className={cx(styles.custom, "truncate text-muted-foreground")}>
                    {deal.cells?.[c.key] ?? <NoValue />}
                  </Td>
                ))}
                <Td className={styles.actions}>
                  <MoveMenu deal={deal} stages={stages} onMove={onMove} className={styles.moveVisible} />
                </Td>
              </OrderedRow>
            );
          })}
        </tbody>
        <tfoot>
          <OrderedRow order={order}>
            <Td className={cx(styles.selection, "fx-col-tick")} />
            <TotalsCell className={cx(styles.identity, "fx-col-name")} columns={[{ key: "company", label: t("list.table.opportunity") }]} />
            {shows("stage") && <TotalsCell data-col="stage" className={styles.stage} columns={[{ key: "stage", label: t("table.stage") }]} />}
            {shows("value") && <TotalsCell data-col="value" className={styles.value} columns={[{ key: "value", label: t("table.value") }]} />}
            {shows("expectedClose") && <TotalsCell data-col="expectedClose" className={styles.close} columns={[{ key: "expectedClose", label: t("table.expectedClose") }]} />}
            {shows("owner") && <TotalsCell data-col="owner" className={styles.owner} columns={[{ key: "owner", label: t("table.owner") }]} />}
            {shows("lastActivity") && <TotalsCell data-col="lastActivity" className={styles.activity} columns={[{ key: "lastActivity", label: t("table.lastActivity") }]} />}
            {/* ponytail: no totals under the opportunity's own columns yet; the board's columns total each currency. */}
            {custom.map((c) => <Td key={c.key} data-col={c.key} className={styles.custom} />)}
            <Td className={styles.actions} />
          </OrderedRow>
        </tfoot>
      </Table></div>
      </TotalsProvider>
      <ShowMore shown={shown} total={sorted.length} onMore={() => setShown((n) => n + ROW_PAGE)} />
    </>
  );
}
