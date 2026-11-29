"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Ban, FileCheck2, Inbox, Kanban, LogIn, MailCheck, MailX } from "lucide-react";
import { Avatar, Person } from "@brand/react/Avatar";
import { Badge, cx, formatDateTime, NoValue, Table, Td, Th, timeAgo } from "@/components/ui";
import { CompanyMark } from "@/components/company-mark";
import { TestBadge } from "@/components/test-record";
import { SortableTh, SortLink } from "@/components/sortable-th";
import { columnsShown } from "@/modules/settings/columns";
import { OrderedRow } from "@/components/list-columns";
import type { PortalAccountState } from "@/modules/partners/portal-accounts";
import type { Partner } from "@/modules/partners/service";
import { hueFor } from "@/common/tones";

/** Money in one cell: the largest currency, and the rest behind a count (never summed). */
export interface MoneyCell {
  top: string;
  /** Every currency, for the title of the "+N". */
  all: string;
  more: number;
  negative?: boolean;
}

export interface PartnerRowView {
  id: string;
  name: string;
  company: string | null;
  companyId: string | null;
  /** The company's logo when the partner is an organisation, else the person's face. */
  logo: string | null;
  face: string | null;
  status: Partner["status"];
  kind: Partner["kind"];
  /** The kind's word when it earns no commission, else null: only those say so (the kind's role). */
  kindBadge: string | null;
  /** "5%", or a fixed amount, "1 500 USD" (PART-12), or null when no share is set. */
  commission: string | null;
  /** The amount is paid per won opportunity: said under it, so the column stays narrow. */
  perWin: boolean;
  location: string | null;
  agreementSigned: boolean;
  leads: number;
  deals: number;
  pipeline: MoneyCell | null;
  won: MoneyCell | null;
  netPaid: MoneyCell | null;
  /** Null for no account; undefined when the viewer may not see portal access. */
  portal?: PortalAccountState | null;
  owner: { name: string; image: string | null } | null;
  createdAt: string;
  /** A test partner: listed, badged, out of the figures. */
  testRecord: boolean;
}

/**
 * A list's own-field columns (PART-09): the fields, each row's values drawn by
 * the server page (they edit in place) by record id and key, and the admin's
 * "+" that adds one. The table draws the cells, so its column menus and order
 * reach them.
 */
export interface CustomColumns {
  /** `sort`: a money column's sort key (`cf.<key>`), which its heading sorts by (K2). */
  fields: { key: string; label: string; sort?: string }[];
  cells: Record<string, Record<string, ReactNode>>;
  end?: ReactNode;
}

/** The headings of `custom`'s columns. */
export function customHeads(custom: CustomColumns | undefined): ReactNode[] {
  return (custom?.fields ?? []).map((f) =>
    f.sort ? (
      <SortableTh key={f.key} data-col={`cf.${f.key}`} sortKey={f.sort} className="fx-col-secondary w-[12%]">
        {f.label}
      </SortableTh>
    ) : (
      <Th key={f.key} data-col={`cf.${f.key}`} className="fx-col-secondary w-[12%]">
        {f.label}
      </Th>
    ),
  );
}

/** One row's cells of `custom`'s columns. */
export function customCells(custom: CustomColumns | undefined, id: string): ReactNode[] {
  return (custom?.fields ?? []).map((f) => (
    <Td key={f.key} data-col={`cf.${f.key}`} className="truncate text-muted-foreground fx-col-secondary">
      {custom!.cells[id]?.[f.key]}
    </Td>
  ));
}

const statusTone = (s: Partner["status"]) =>
  s === "active" ? "good" : s === "ended" ? "neutral" : "warning";

/**
 * Since, Portal and the kind beside a status only from 1400px: at 1280 the
 * partner's name, the money and the owner's name take the room (the portal
 * state is on the cards and the partner page).
 */
const WIDE = "max-[1399px]:hidden";

const PORTAL_ICON = { active: LogIn, invited: MailCheck, invite_expired: MailX, disabled: Ban } as const;
const PORTAL_TONE = {
  active: "text-success-600",
  invited: "text-warning-600",
  invite_expired: "text-muted-foreground",
  disabled: "text-danger-600",
} as const;

/**
 * The partners table. Every row is one height whatever it holds: the name's
 * second line is an `fx-cell-sub` (gone when empty, the name then on the row's
 * centre line), and every other cell
 * is one line (money shows its largest currency and counts the rest), so a
 * partner with three currencies sits level with one who has none.
 */
export function PartnerTable({
  rows,
  hiddenColumns = [],
  portal,
  footer,
  order = [],
  widths,
  custom,
}: {
  rows: PartnerRowView[];
  /** The person's column order (column-choice.ts); `hiddenColumns` already holds the ones they hid. */
  order?: readonly string[];
  /** The widths the person dragged its columns to (Corwin). */
  widths?: Readonly<Record<string, number>>;
  /** Prop-drilled: this is a client component and the setting is server-read. */
  hiddenColumns?: readonly string[];
  /** Portal access is an admin's to see, as on the partner page. */
  portal: boolean;
  /** The list's pager, drawn at the card's foot. */
  footer?: ReactNode;
  /** An admin's own fields as columns (PART-09): their headings, each row's cells by partner id, and the "+" that adds one. */
  custom?: CustomColumns;
}) {
  const t = useTranslations("partners");
  const tp = useTranslations("portal.staff.states");
  const shows = columnsShown(hiddenColumns, "partners");
  const place = shows("company") || shows("location");

  return (
    // Fixed columns, so a long name or company is cut short rather than
    // pushing the table wider than the screen. Nine built-in columns, two more
    // than a usual list, so its scroll floor counts them as two of the team's own.
    <Table className="fx-table-stack table-fixed" footer={footer} wide={(custom?.fields.length ?? 0) + 2}>
      <thead>
        <OrderedRow head order={order} widths={widths} end={custom?.end}>
          {/* The heading names both lines of the cell, as the Leads list's
              does: the partner's sort, then the second line's company and
              region sorts after it, on one line (a heading never wraps). */}
          <Th className="w-[26.5%] fx-col-name">
            <SortLink sortKey="name">{t("table.name")}</SortLink>
            {place ? (
              <small>
                {shows("company") && <SortLink sortKey="company">{t("table.company")}</SortLink>}
                {shows("location") && <SortLink sortKey="location">{t("table.region")}</SortLink>}
              </small>
            ) : null}
          </Th>
          {/* Wide enough for "Pending" whole: at 8.5% the chip read "Ac…". */}
          {shows("status") && <SortableTh data-col="status" sortKey="status" className="w-[10%]">{t("table.status")}</SortableTh>}
          {shows("commission") && (
            <SortableTh data-col="commission" sortKey="commission" className="fx-col-optional w-[8%] text-right">
              <span title={t("table.commission")}>{t("table.shareHead")}</span>
            </SortableTh>
          )}
          {shows("introduced") && <Th data-col="introduced" className="w-[10%]">{t("table.introduced")}</Th>}
          {/* Money is per currency and never summed, so there is no one
              number to order these by. The money columns are as wide as their
              figures; the room goes to the partner's name. */}
          {shows("pipeline") && (
            <Th data-col="pipeline" className="fx-col-optional w-[10%] text-right" title={t("table.pipeline")}>
              {t("table.pipelineHead")}
            </Th>
          )}
          {shows("won") && <Th data-col="won" className="fx-col-optional w-[9.5%] text-right">{t("table.won")}</Th>}
          {shows("netPaid") && (
            <Th data-col="netPaid" className="fx-col-optional w-[11%] text-right" title={t("table.netPaidHint")}>
              {t("table.netPaid")}
            </Th>
          )}
          {portal && shows("portal") && <Th data-col="portal" className={cx("fx-col-secondary w-[7%] text-center", WIDE)}>{t("table.portal")}</Th>}
          {shows("owner") && <SortableTh data-col="owner" sortKey="owner" className="fx-col-secondary w-[11%]">{t("table.owner")}</SortableTh>}
          {shows("createdAt") && (
            <SortableTh data-col="createdAt" sortKey="createdAt" className={cx("fx-col-secondary w-[7%] text-right", WIDE)}>
              {t("table.since")}
            </SortableTh>
          )}
          {customHeads(custom)}
        </OrderedRow>
      </thead>
      <tbody>
        {rows.map((r) => (
          <OrderedRow key={r.id} order={order} end={custom?.end ? <Td className="max-sm:hidden" /> : null}>
            <Td className="fx-cell-primary fx-col-name">
              <span className="flex items-center gap-3">
                {r.companyId ? (
                  <CompanyMark name={r.company ?? r.name} image={r.logo} size="sm" />
                ) : (
                  <Avatar name={r.name} image={r.face} size="md" />
                )}
                <span className="min-w-0">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Link href={`/partners/${r.id}`} title={r.name} className="row-link block truncate font-medium text-foreground hover:text-accent-700">
                      {r.name}
                    </Link>
                    {r.testRecord ? <TestBadge className="shrink-0" /> : null}
                  </span>
                  {/* Empty, it takes no room and the name sits on the row's centre line. */}
                  {place ? (
                    <span className="fx-cell-sub max-sm:hidden">
                      {[shows("company") ? r.company : null, shows("location") ? r.location : null].filter(Boolean).join(" · ")}
                    </span>
                  ) : null}
                </span>
              </span>
            </Td>
            {shows("status") && (
              <Td data-col="status" className="fx-cell-end">
                <span className="flex items-center gap-1 whitespace-nowrap">
                  <Badge tone={statusTone(r.status)} className="fx-chip-dot capitalize">{t(`statuses.${r.status}`)}</Badge>
                  {/* An earning kind (referral) is nearly every partner, so only the
                      other kinds say so, where there is room beside the status. */}
                  {r.kindBadge ? <Badge tone={hueFor(r.kind)} className={WIDE}>{r.kindBadge}</Badge> : null}
                </span>
              </Td>
            )}
            {shows("commission") && (
              <Td data-col="commission" className="fx-num fx-col-optional">
                <span className="inline-flex items-center justify-end gap-1.5">
                  {r.agreementSigned ? (
                    <span title={t("agreements.yes")} className="inline-flex text-success-600">
                      <FileCheck2 size={14} aria-hidden />
                      <span className="sr-only">{t("agreements.yes")}</span>
                    </span>
                  ) : null}
                  {r.commission ? (
                    r.perWin ? (
                      <span className="text-right">
                        <span className="block whitespace-nowrap">{r.commission}</span>
                        <span className="block text-xs text-muted-foreground">{t("table.perWin")}</span>
                      </span>
                    ) : (
                      r.commission
                    )
                  ) : (
                    <NoValue />
                  )}
                </span>
              </Td>
            )}
            {shows("introduced") && (
              <Td data-col="introduced" className="whitespace-nowrap tabular-nums">
                {r.leads + r.deals === 0 ? (
                  <NoValue />
                ) : (
                  <>
                    <span className="sr-only">{t("table.introducedHint", { leadCount: r.leads, dealCount: r.deals })}</span>
                    <span aria-hidden className="inline-flex items-center gap-3">
                      <span className="inline-flex items-center gap-1">
                        <Inbox size={13} className="text-muted-foreground" />
                        {r.leads}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Kanban size={13} className="text-muted-foreground" />
                        {r.deals}
                      </span>
                    </span>
                  </>
                )}
              </Td>
            )}
            {shows("pipeline") && (
              <Td data-col="pipeline" className="fx-num fx-col-optional">
                <Money cell={r.pipeline} />
              </Td>
            )}
            {shows("won") && (
              <Td data-col="won" className="fx-num fx-col-optional">
                <Money cell={r.won} />
              </Td>
            )}
            {shows("netPaid") && (
              <Td data-col="netPaid" className="fx-num fx-col-optional">
                <Money cell={r.netPaid} />
              </Td>
            )}
            {portal && shows("portal") && (
              <Td data-col="portal" className={cx("fx-col-secondary text-center", WIDE)}>
                {r.portal ? (
                  <PortalIcon state={r.portal} label={tp(r.portal)} />
                ) : (
                  <NoValue />
                )}
              </Td>
            )}
            {shows("owner") && (
              <Td data-col="owner" className="fx-col-secondary">
                {r.owner ? (
                  <Person name={r.owner.name} image={r.owner.image} size="xs" className="max-w-full" />
                ) : (
                  <span className="text-xs text-muted-foreground">{t("detail.noOwner")}</span>
                )}
              </Td>
            )}
            {shows("createdAt") && (
              <Td data-col="createdAt" className={cx("fx-num text-xs text-muted-foreground fx-col-secondary", WIDE)}>
                {/* Hydrates against a clock that has moved on: see timeAgo in components/ui.tsx. */}
                <span title={formatDateTime(r.createdAt)} suppressHydrationWarning>
                  {timeAgo(new Date(r.createdAt))}
                </span>
              </Td>
            )}
            {customCells(custom, r.id)}
          </OrderedRow>
        ))}
      </tbody>
    </Table>
  );
}

/** The largest currency, and "+N" for the others (their figures in its title). */
export function Money({ cell }: { cell: MoneyCell | null }) {
  if (!cell) return <NoValue />;
  return (
    <span className="inline-flex items-center justify-end gap-1.5">
      <span className={cx("truncate", cell.negative && "text-danger-600")}>{cell.top}</span>
      {cell.more > 0 ? (
        <span title={cell.all} className="rounded-full bg-secondary px-1.5 text-[11px] font-medium text-muted-foreground">
          +{cell.more}
        </span>
      ) : null}
    </span>
  );
}

/** Whether the partner uses the portal, as one icon with its state for a title. */
export function PortalIcon({ state, label }: { state: PortalAccountState; label: string }) {
  const Icon = PORTAL_ICON[state];
  return (
    <span title={label} className={cx("inline-flex", PORTAL_TONE[state])}>
      <Icon size={15} aria-hidden />
      <span className="sr-only">{label}</span>
    </span>
  );
}
