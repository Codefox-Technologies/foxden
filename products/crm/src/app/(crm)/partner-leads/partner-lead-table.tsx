"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { CalendarClock, CircleAlert, Handshake } from "lucide-react";
import { Avatar, Person } from "@brand/react/Avatar";
import { Badge, cx, formatDateTime, NoValue, Table, Td, Th, timeAgo } from "@/components/ui";
import { CompanyMark } from "@/components/company-mark";
import { SortableTh, SortLink } from "@/components/sortable-th";
import { TestBadge } from "@/components/test-record";
import { OrderedRow } from "@/components/list-columns";
import { columnsShown } from "@/modules/settings/columns";
import { partnerLeadStageTone as stageTone } from "@/modules/partner-leads/journey";
import { customCells, customHeads, type CustomColumns } from "../partners/partner-table";
import type { PartnerLead } from "@/modules/partner-leads/service";

export interface PartnerLeadRowView {
  id: string;
  name: string;
  company: string | null;
  /** The company's logo when it has one, else the person's face or initials. */
  logo: string | null;
  face: string | null;
  location: string | null;
  kind: PartnerLead["kind"];
  status: PartnerLead["status"];
  owner: { name: string; image: string | null } | null;
  lastTouchAt: string | null;
  /** The earliest open task: its title, its due day as the server reads it, and whether it has passed. */
  nextTask: { id: string; title: string; due: string | null; overdue: boolean } | null;
  needsNextStep: boolean;
  partner: { id: string; name: string } | null;
  testRecord: boolean;
  createdAt: string;
}

/** Added only from 1400px: at 1280 the name, the next step and the owner take the room. */
const WIDE = "max-[1399px]:hidden";

/**
 * The partnership leads table, in the Partners list's shape. Every row is one
 * height: the name's second line (company and region) is an `fx-cell-sub`,
 * gone when empty, and every other cell is one line. The row opens the
 * record; the next step's task and the partner it became are their own links.
 */
export function PartnerLeadTable({
  rows,
  hiddenColumns = [],
  footer,
  words,
  order = [],
  widths,
  custom,
}: {
  rows: PartnerLeadRowView[];
  /** The person's column order and dragged widths (column-choice.ts, Corwin); `hiddenColumns` holds the ones they hid. */
  order?: readonly string[];
  widths?: Readonly<Record<string, number>>;
  /** Prop-drilled: this is a client component and the setting is server-read. */
  hiddenColumns?: readonly string[];
  /** The list's pager, drawn at the card's foot. */
  footer?: ReactNode;
  /** Each status's and kind's word, from the instance's lists. */
  words: { status: Record<string, string>; kind: Record<string, string> };
  /** An admin's own fields as columns (PART-09), as on the Partners list. */
  custom?: CustomColumns;
}) {
  const t = useTranslations("partnerLeads");
  const shows = columnsShown(hiddenColumns, "partnerLeads");
  const place = shows("company") || shows("location");

  return (
    <Table className="fx-table-stack table-fixed" footer={footer} wide={custom?.fields.length ?? 0}>
      <thead>
        <OrderedRow head order={order} widths={widths} end={custom?.end}>
          <Th className="w-[25%] fx-col-name">
            <SortLink sortKey="name">{t("table.name")}</SortLink>
            {place ? (
              <small>
                {shows("company") && <SortLink sortKey="company">{t("table.company")}</SortLink>}
                {shows("location") && <SortLink sortKey="location">{t("table.region")}</SortLink>}
              </small>
            ) : null}
          </Th>
          {shows("kind") && <SortableTh data-col="kind" sortKey="kind" className="fx-col-optional w-[9%]">{t("table.kind")}</SortableTh>}
          {shows("status") && <SortableTh data-col="status" sortKey="status" className="w-[11%]">{t("table.status")}</SortableTh>}
          {shows("owner") && <SortableTh data-col="owner" sortKey="owner" className="fx-col-secondary w-[11%]">{t("table.owner")}</SortableTh>}
          {shows("lastTouch") && <SortableTh data-col="lastTouch" sortKey="lastTouch" className="fx-col-optional w-[10%]">{t("table.lastTouch")}</SortableTh>}
          {shows("nextStep") && <Th data-col="nextStep" className="w-[25%]">{t("table.nextStep")}</Th>}
          {shows("createdAt") && (
            <SortableTh data-col="createdAt" sortKey="createdAt" className={cx("fx-col-secondary w-[8%] text-right", WIDE)}>
              {t("table.added")}
            </SortableTh>
          )}
          {customHeads(custom)}
        </OrderedRow>
      </thead>
      <tbody>
        {rows.map((r) => {
          const overdue = r.nextTask?.overdue ?? false;
          return (
            <OrderedRow key={r.id} order={order} end={custom?.end ? <Td className="max-sm:hidden" /> : null}>
              <Td className="fx-cell-primary fx-col-name">
                <span className="flex items-center gap-3">
                  {r.logo ? <CompanyMark name={r.company ?? r.name} image={r.logo} size="sm" /> : <Avatar name={r.name} image={r.face} size="md" />}
                  <span className="min-w-0">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <Link href={`/partner-leads/${r.id}`} title={r.name} className="row-link block truncate font-medium text-foreground hover:text-accent-700">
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
              {shows("kind") && <Td data-col="kind" className="fx-col-optional truncate text-muted-foreground">{words.kind[r.kind] ?? r.kind}</Td>}
              {shows("status") && (
                <Td data-col="status" className="fx-cell-end">
                  <Badge tone={stageTone(r.status)} className="fx-chip-dot">{words.status[r.status] ?? r.status}</Badge>
                </Td>
              )}
              {shows("owner") && (
                <Td data-col="owner" className="fx-col-secondary">
                  {r.owner ? (
                    <Person name={r.owner.name} image={r.owner.image} size="xs" className="max-w-full" />
                  ) : (
                    <span className="text-xs text-muted-foreground">{t("unassigned")}</span>
                  )}
                </Td>
              )}
              {shows("lastTouch") && (
                <Td data-col="lastTouch" className="fx-col-optional whitespace-nowrap text-xs text-muted-foreground">
                  {r.lastTouchAt ? (
                    // Hydrates against a clock that has moved on: see timeAgo in components/ui.tsx.
                    <span title={formatDateTime(r.lastTouchAt)} suppressHydrationWarning>
                      {timeAgo(new Date(r.lastTouchAt))}
                    </span>
                  ) : (
                    t("table.never")
                  )}
                </Td>
              )}
              {shows("nextStep") && (
                <Td data-col="nextStep">
                  {r.nextTask ? (
                    <Link href={`/tasks/${r.nextTask.id}`} title={r.nextTask.title} className="flex min-w-0 items-center gap-1.5 text-sm hover:text-accent-700">
                      <CalendarClock size={14} className={cx("shrink-0", overdue ? "text-danger-600" : "text-muted-foreground")} aria-hidden />
                      <span className="truncate">{r.nextTask.title}</span>
                      {r.nextTask.due ? (
                        <span className={cx("shrink-0 text-xs tabular-nums", overdue ? "font-medium text-danger-700" : "text-muted-foreground")}>
                          {r.nextTask.due}
                        </span>
                      ) : null}
                    </Link>
                  ) : r.partner ? (
                    <Link href={`/partners/${r.partner.id}`} title={r.partner.name} className="flex min-w-0 items-center gap-1.5 text-sm text-accent-700 hover:underline">
                      <Handshake size={14} className="shrink-0" aria-hidden />
                      <span className="truncate">{r.partner.name}</span>
                    </Link>
                  ) : r.needsNextStep ? (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-warning-700">
                      <CircleAlert size={14} aria-hidden />
                      {t("table.noNextStep")}
                    </span>
                  ) : (
                    <NoValue />
                  )}
                </Td>
              )}
              {shows("createdAt") && (
                <Td data-col="createdAt" className={cx("fx-num text-xs text-muted-foreground fx-col-secondary", WIDE)}>
                  <span title={formatDateTime(r.createdAt)} suppressHydrationWarning>
                    {timeAgo(new Date(r.createdAt))}
                  </span>
                </Td>
              )}
              {customCells(custom, r.id)}
            </OrderedRow>
          );
        })}
      </tbody>
    </Table>
  );
}
