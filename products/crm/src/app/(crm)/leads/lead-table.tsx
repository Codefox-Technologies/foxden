"use client";

import Link from "next/link";
import { Avatar, Person } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { useMemo, useState, useTransition, type ComponentProps, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Badge, cx, formatDateTime, leadStatusTone, NoValue, OptionLabel, Table, Td, Th, timeAgo } from "@/components/ui";
import type { Tone } from "@/common/tones";
import { SortLink } from "@/components/sortable-th";
import type { Lead } from "@/modules/leads/service";
import { columnsShown } from "@/modules/settings/columns";
import { stageLabel, type LeadStageLabels } from "@/modules/leads/stage-labels";
import { buttonClass, Select } from "@brand/react/controls";
import styles from "./leads.module.css";
import { CompanyMark } from "@/components/company-mark";
import { TestBadge } from "@/components/test-record";
import { OrderedRow } from "@/components/list-columns";
import { CellEdit, type CellBox } from "@/components/cell-edit";
import { RegionCellEdit } from "@/components/region-field";
import { TotalsCell } from "@/components/column-totals";
import type { InlineOption } from "@/components/inline-edit";
import { setCustomFieldValueAction } from "@/app/(crm)/custom-field-actions";
import { assignLeadAction, bulkAssignLeadsAction, bulkDeleteLeadsAction, bulkDisqualifyLeadsAction, bulkEnrichLeadsAction, bulkMoveLeadsAction, patchLeadFieldAction } from "./actions";
import { announceBulk, BulkMenu } from "@/components/bulk-menu";
import { useToastError } from "@/components/toasts";
import { toast } from "@brand/react/toast-store";
import { STAGE_KEY } from "@/modules/leads/stage-roles";

interface LeadRow {
  id: string;
  name: string;
  /** The person's contact, whose stable id gives their colour (den canon v9, 7.9). */
  contactId?: string | null;
  contactAvatarUrl?: string | null;
  companyLogoUrl?: string | null;
  jobTitle: string | null;
  email: string | null;
  /** HQ line only, no personal channel yet — see `contactChannel`. */
  switchboard: boolean;
  company: string | null;
  companyId: string | null;
  dealId: string | null;
  dealTitle: string | null;
  /** Already a label — the page names it, since the rule needs the settings. */
  leadSource: string | null;
  /** Its colour on Settings → Picklists, when it has one. */
  leadSourceTone?: Tone | null;
  source: string;
  status: Lead["status"];
  location: string | null;
  ownerName: string | null;
  ownerAvatarUrl?: string | null;
  lastContacted: string | null;
  createdAt: string;
  /** Left out of every number; listed here, badged, so it can be found and unflagged. */
  testRecord: boolean;
  /** The custom fields shown as columns, as text by key (Corwin). */
  custom?: Record<string, string | null>;
  /** Where a relation column's record opens, by key (Corwin). */
  customHref?: Record<string, string>;
  /** What the cells edit from (Corwin): the stored lead source, the owner's id, each custom value as its box takes it. */
  leadSourceValue?: string | null;
  ownerId?: string | null;
  customInput?: Record<string, string>;
}

/** The editors the page offers (Corwin): absent, the cells only read. */
interface LeadCellEditors {
  leadSources: InlineOption[];
  owners: InlineOption[];
  /** Per custom column: its box, or null where a cell is too small for it (several lines, ticks). */
  custom: Record<string, CellBox | null>;
}

/** Leads table with row-selection + a bulk bar (assign, move, disqualify, delete, enrich).
 * A converted lead has an opportunity and can be neither, so it gets no checkbox.
 *
 * `hiddenColumns` is prop-drilled for the same reason the sidebar's modules
 * are: this is a client component, and the setting is read on the server. */
export function LeadTable({
  rows,
  lushaEnabled,
  hiddenColumns = [],
  stageLabels = [],
  compact = false,
  footer,
  customColumns = [],
  order = [],
  widths,
  addField,
  edit,
  totals = false,
  reasons = [],
  moveStages = [],
}: {
  rows: LeadRow[];
  /** The working stages the bulk bar moves to, in the list's order and words. */
  moveStages?: readonly { value: string; label: string }[];
  /** The disqualify reasons the bulk bar offers, in the instance's order and words (Anselm). */
  reasons?: readonly { value: string; label: string }[];
  /** An admin's own fields set to show on the list (Settings → Customize), after the built-in columns. */
  customColumns?: readonly { key: string; label: string; /** A money column sorts (Corwin). */ sortKey?: string }[];
  compact?: boolean;
  /** The list's pager, drawn at the card's foot. */
  footer?: ReactNode;
  lushaEnabled?: boolean;
  hiddenColumns?: readonly string[];
  /** Prop-drilled with the columns, and for the same reason. */
  stageLabels?: LeadStageLabels;
  /** The person's column order (column-choice.ts); `hiddenColumns` already holds the ones they hid. */
  order?: readonly string[];
  /** The widths the person dragged its columns to (Corwin). */
  widths?: Readonly<Record<string, number>>;
  /** The admin's "+" heading, a field added right on the list (Corwin). */
  addField?: ReactNode;
  /** Cells edited in place, through the lead page's own saves (Corwin). */
  edit?: LeadCellEditors;
  /** A footer of totals under the columns, inside a `TotalsProvider` (Corwin). */
  totals?: boolean;
}) {
  const t = useTranslations("leads");
  const shows = columnsShown(hiddenColumns, "leads");
  const companyVisible = shows("company") || shows("location");
  const sourceVisible = shows("leadSource") || shows("source");
  const activityVisible = shows("lastContacted") || shows("createdAt");
  const label = (slug: string) => stageLabel(stageLabels, slug, (k) => t(`statuses.${k}`));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [reasonCode, setReasonCode] = useState("");
  const tt = useTranslations("common.toast");
  const fail = useToastError();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pending, startTransition] = useTransition();
  // A cell as the list draws it, made an editor when the page offers one.
  const editable = (cell: ReactNode, props: Omit<ComponentProps<typeof CellEdit>, "children"> | null | undefined) =>
    edit && props ? <CellEdit {...props}>{cell}</CellEdit> : cell;

  const selectableIds = useMemo(
    () => rows.filter((r) => r.status !== STAGE_KEY.converted).map((r) => r.id),
    [rows],
  );
  const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selected.has(id));

  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  const toggleAll = () =>
    setSelected(allSelected ? new Set() : new Set(selectableIds));

  const disqualify = () => {
    if (selected.size === 0) return;
    const fd = new FormData();
    for (const id of selected) fd.append("leadId", id);
    if (reasonCode) fd.set("reasonCode", reasonCode);
    const count = selected.size;
    startTransition(async () => {
      try {
        await bulkDisqualifyLeadsAction(fd);
        toast(tt("bulkDisqualified", { count }), { tone: "success" });
        setSelected(new Set());
      } catch (error) {
        fail(tt("bulkDisqualifyFailed"), error);
      }
    });
  };

  const remove = () => {
    if (selected.size === 0) return;
    const fd = new FormData();
    for (const id of selected) fd.append("leadId", id);
    const count = selected.size;
    startTransition(async () => {
      try {
        await bulkDeleteLeadsAction(fd);
        toast(tt("bulkDeleted", { count }), { tone: "success" });
        setSelected(new Set());
      } catch (error) {
        fail(tt("bulkDeleteFailed"), error);
      }
      setConfirmDelete(false);
    });
  };

  // Assign to… and Move to stage…: each lead through its single action's service.
  const bulk = (run: (ids: string[]) => ReturnType<typeof bulkMoveLeadsAction>, done: (count: number) => string) => {
    const ids = [...selected];
    startTransition(async () => {
      try {
        announceBulk(await run(ids), { done, refused: (count) => t("bulkRefused", { count }) });
        setSelected(new Set());
      } catch (error) {
        fail(tt("bulkFailed"), error);
      }
    });
  };

  const enrich = () => {
    if (selected.size === 0) return;
    const fd = new FormData();
    for (const id of selected) fd.append("leadId", id);
    startTransition(async () => {
      try {
        const res = await bulkEnrichLeadsAction(fd);
        if (res?.message) toast(res.message, { tone: "success" });
        setSelected(new Set());
      } catch (error) {
        fail(tt("enrichFailed"), error);
      }
    });
  };

  return (
    <div className="fit-fill space-y-3">
      {selected.size > 0 ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card/80 p-3">
          <span className="text-sm font-medium">{t("selected", { count: selected.size })}</span>
          {edit ? (
            <BulkMenu
              label={t("bulkAssign")}
              disabled={pending}
              options={[{ value: "", label: t("bulkUnassign") }, ...edit.owners]}
              onPick={(owner) => bulk((ids) => bulkAssignLeadsAction(ids, owner), (count) => t("bulkAssigned", { count }))}
            />
          ) : null}
          {moveStages.length ? (
            <BulkMenu
              label={t("bulkMove")}
              disabled={pending}
              options={moveStages}
              onPick={(stage) => bulk((ids) => bulkMoveLeadsAction(ids, stage), (count) => t("bulkMoved", { count }))}
            />
          ) : null}
          <Select
            value={reasonCode}
            onChange={(e) => setReasonCode(e.target.value)}
            aria-label={t("disqualifyReasonCode")}
            className="fx-input-sm w-auto"
          >
            <option value="">{t("disqualifyReasonPlaceholder")}</option>
            {reasons.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </Select>
          <button
            type="button"
            onClick={disqualify}
            disabled={pending}
            className={buttonClass({ variant: "primary" })}
          >
            {t("bulkDisqualify")}
          </button>
          {confirmDelete ? (
            <span className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">{t("bulkDeleteConfirm", { count: selected.size })}</span>
              <button type="button" onClick={remove} disabled={pending} className={buttonClass({ variant: "danger" })}>
                {pending ? t("bulkDeleting") : t("bulkDeleteYes")}
              </button>
              <button type="button" onClick={() => setConfirmDelete(false)} disabled={pending} className={buttonClass()}>
                {t("bulkDeleteCancel")}
              </button>
            </span>
          ) : (
            <button type="button" onClick={() => setConfirmDelete(true)} disabled={pending} className={buttonClass()}>
              {t("bulkDelete")}
            </button>
          )}
          {lushaEnabled ? (
            <button
              type="button"
              onClick={enrich}
              disabled={pending}
              className={buttonClass()}
            >
              {t("bulkEnrich")}
            </button>
          ) : null}
        </div>
      ) : null}


      {/* Wide with the team's own columns: it scrolls sideways (Corwin). */}
      <Table className={cx(styles.table, compact && styles.compact)} footer={footer} wide={customColumns.length}>
        <thead>
          <OrderedRow head order={order} widths={widths} end={addField}>
            <Th className={cx(styles.selection, "fx-col-tick")}>
              <input type="checkbox" className="size-4" aria-label={t("selectAll")}
                checked={allSelected} onChange={toggleAll} disabled={selectableIds.length === 0} />
            </Th>
            <Th className={cx(styles.identity, "fx-col-name")}>
              <SortLink sortKey="name">{t("table.name")}</SortLink>
              {shows("jobTitle") && <small><SortLink sortKey="jobTitle">{t("table.jobTitle")}</SortLink></small>}
            </Th>
            {companyVisible && <Th data-col="company,location" className={styles.company}>
              {shows("company") && <SortLink sortKey="company">{t("table.company")}</SortLink>}
              {shows("location") && <small><SortLink sortKey="location">{t("table.region")}</SortLink></small>}
            </Th>}
            {sourceVisible && <Th data-col="leadSource,source" className={styles.source}>
              {shows("leadSource") && <SortLink sortKey="leadSource">{t("table.leadSource")}</SortLink>}
              {shows("source") && <small><SortLink sortKey="source">{t("table.source")}</SortLink></small>}
            </Th>}
            {shows("status") && <Th data-col="status" className={styles.stage}><SortLink sortKey="status">{t("table.status")}</SortLink></Th>}
            {shows("owner") && <Th data-col="owner" className={styles.owner}><SortLink sortKey="owner">{t("table.owner")}</SortLink></Th>}
            {activityVisible && <Th data-col="lastContacted,createdAt" className={styles.activity}>
              {shows("lastContacted") && <SortLink sortKey="lastContacted">{t("table.lastContacted")}</SortLink>}
              {shows("createdAt") && <small><SortLink sortKey="createdAt">{t("table.received")}</SortLink></small>}
            </Th>}
            {customColumns.map((c) => (
              <Th key={c.key} data-col={`cf.${c.key}`} className={styles.custom}>
                {c.sortKey ? <SortLink sortKey={c.sortKey}>{c.label}</SortLink> : c.label}
              </Th>
            ))}
          </OrderedRow>
        </thead>
        <tbody>
          {rows.map((r) => (
            <OrderedRow key={r.id} order={order} end={addField ? <Td /> : null} aria-selected={selected.has(r.id)}>
              <Td className={cx(styles.selection, "fx-col-tick")}>
                {r.status !== STAGE_KEY.converted ? <input type="checkbox" className="size-4" aria-label={r.name}
                  checked={selected.has(r.id)} onChange={() => toggle(r.id)} /> : null}
              </Td>
              <Td className={cx(styles.identity, "fx-col-name")}>
                <div className="flex items-center gap-3">
                  <Avatar name={r.name} image={r.contactAvatarUrl} hue={personHue(r.contactId)} person={r.contactId} size="md" />
                  <div className="min-w-0">
                    {/* The badges ride the name's line; an empty job title or
                        email line takes no room, and the row keeps its height
                        (leads.module.css), so what is left sits centred. */}
                    <div className="flex items-center gap-1.5">
                      <Link href={`/leads/${r.id}`} title={compact ? [r.jobTitle, r.email].filter(Boolean).join(" · ") : undefined} className="row-link min-w-0 truncate font-semibold hover:text-accent-700">{r.name}</Link>
                      {r.switchboard && <Badge tone="outline" title={t("switchboardHint")}>{t("switchboard")}</Badge>}
                      {r.testRecord ? <TestBadge /> : null}
                    </div>
                    {shows("jobTitle") && <p className={cx("fx-cell-sub", styles.detail)} title={r.jobTitle ?? undefined}>{r.jobTitle}</p>}
                    <p className={cx("fx-cell-sub", styles.detail, styles.email)} title={r.email ?? undefined}>{r.email}</p>
                  </div>
                </div>
              </Td>
              {companyVisible && <Td data-col="company,location" className={styles.company}>
                <div className="flex items-center gap-2.5">
                  {shows("company") && r.company && <CompanyMark name={r.company} image={r.companyLogoUrl} size="md" />}
                  <div className="min-w-0">
                    {shows("company") && (r.companyId && r.company ?
                      <Link href={`/companies/${r.companyId}`} className="block truncate hover:text-accent-700" title={r.company}>{r.company}</Link> :
                      <span className="block truncate text-muted-foreground">{r.company ?? <NoValue />}</span>)}
                    {shows("location") && (() => {
                      const cell = <span className={cx("fx-cell-sub block", styles.detail)} title={r.location ?? undefined}>{r.location || (edit ? <NoValue /> : null)}</span>;
                      return edit ? <RegionCellEdit value={r.location} label={t("table.region")} action={(v) => patchLeadFieldAction(r.id, "location", v)}>{cell}</RegionCellEdit> : cell;
                    })()}
                  </div>
                </div>
              </Td>}
              {sourceVisible && <Td data-col="leadSource,source" className={styles.source}>
                {shows("leadSource") && editable(<span className="block truncate" title={r.leadSource ?? undefined}>{r.leadSource ? <OptionLabel label={r.leadSource} tone={r.leadSourceTone} /> : <NoValue />}</span>, edit && {
                  value: r.leadSourceValue, label: t("table.leadSource"), options: edit.leadSources, action: (v) => patchLeadFieldAction(r.id, "leadSource", v),
                })}
                {shows("source") && <p className={`${styles.detail} capitalize`}>{r.source}</p>}
              </Td>}
              {shows("status") && <Td data-col="status" className={styles.stage}>
                <Badge tone={leadStatusTone(r.status)} className="fx-chip-dot" title={label(r.status)}>{label(r.status)}</Badge>
                {r.dealId && <Link href={`/deals/${r.dealId}`} title={r.dealTitle ?? undefined}
                  className="mt-1 block truncate text-xs text-accent-700">{r.dealTitle ?? t("table.deal")} ↗</Link>}
              </Td>}
              {shows("owner") && <Td data-col="owner" className={styles.owner}>
                {editable(r.ownerName ? <Person name={r.ownerName} image={r.ownerAvatarUrl} hue={personHue(r.ownerId)} person={r.ownerId} size="xs"><span className="truncate" title={r.ownerName}>{r.ownerName}</span></Person> :
                  <span className="text-xs text-muted-foreground">Unassigned</span>, edit && {
                  value: r.ownerId, label: t("table.owner"), options: edit.owners, action: (v) => assignLeadAction(r.id, v),
                })}
              </Td>}
              {activityVisible && <Td data-col="lastContacted,createdAt" className={styles.activity}>
                {shows("lastContacted") && (r.lastContacted ?
                  <span title={formatDateTime(r.lastContacted)} suppressHydrationWarning>{timeAgo(r.lastContacted)}</span> :
                  <span className="text-muted-foreground">Not contacted</span>)}
                {shows("createdAt") && <p className={styles.detail} title={formatDateTime(r.createdAt)} suppressHydrationWarning>
                  Added {timeAgo(new Date(r.createdAt))}
                </p>}
              </Td>}
              {customColumns.map((c) => (
                <Td key={c.key} data-col={`cf.${c.key}`} className={styles.custom}>
                  {editable(
                    <span className="block truncate" title={r.custom?.[c.key] ?? undefined}>
                      {r.customHref?.[c.key] ? (
                        <Link href={r.customHref[c.key]!} className="text-accent-700 hover:underline">{r.custom?.[c.key]}</Link>
                      ) : (r.custom?.[c.key] ?? <NoValue />)}
                    </span>,
                    edit?.custom[c.key] && {
                      ...edit.custom[c.key], value: r.customInput?.[c.key], label: c.label, action: (v) => setCustomFieldValueAction("lead", r.id, c.key, v),
                    },
                  )}
                </Td>
              ))}
            </OrderedRow>
          ))}
        </tbody>
        {totals ? (
          <tfoot>
            <OrderedRow order={order} end={addField ? <Td /> : null}>
              <Td className={cx(styles.selection, "fx-col-tick")} />
              <TotalsCell className={cx(styles.identity, "fx-col-name")} columns={[{ key: "name", label: t("table.name") }]} />
              {companyVisible && <TotalsCell data-col="company,location" className={styles.company} columns={[
                ...(shows("company") ? [{ key: "company", label: t("table.company") }] : []),
                ...(shows("location") ? [{ key: "location", label: t("table.region") }] : []),
              ]} />}
              {sourceVisible && <TotalsCell data-col="leadSource,source" className={styles.source} columns={[
                ...(shows("leadSource") ? [{ key: "leadSource", label: t("table.leadSource") }] : []),
                ...(shows("source") ? [{ key: "source", label: t("table.source") }] : []),
              ]} />}
              {shows("status") && <TotalsCell data-col="status" className={styles.stage} columns={[{ key: "status", label: t("table.status") }]} />}
              {shows("owner") && <TotalsCell data-col="owner" className={styles.owner} columns={[{ key: "owner", label: t("table.owner") }]} />}
              {activityVisible && <TotalsCell data-col="lastContacted,createdAt" className={styles.activity} columns={[
                ...(shows("lastContacted") ? [{ key: "lastContacted", label: t("table.lastContacted") }] : []),
                ...(shows("createdAt") ? [{ key: "createdAt", label: t("table.received") }] : []),
              ]} />}
              {customColumns.map((c) => <TotalsCell key={c.key} data-col={`cf.${c.key}`} className={styles.custom} columns={[{ key: `cf.${c.key}`, label: c.label }]} />)}
            </OrderedRow>
          </tfoot>
        ) : null}
      </Table>
    </div>
  );
}
