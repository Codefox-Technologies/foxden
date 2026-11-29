import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { EmptyState } from "@brand/react/feedback";
import { Avatar, Person } from "@brand/react/Avatar";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { businessWallClock } from "@/common/business-days";
import { CompanyMark } from "@/components/company-mark";
import { Badge, LinkButton, NoValue, Pager, Table, Td, Th, cx, formatDateTime, leadStatusTone, timeAgo, type BadgeTone } from "@/components/ui";
import { personAvatar } from "@/modules/contacts/avatar";
import { faceOf, recordFaces, type RecordFace } from "@/modules/dashboards/record-faces";
import { stageLabel } from "@/modules/leads/stage-labels";
import type { Lead } from "@/modules/leads/service";
import { datesLabel } from "../../viz";
import { salesDrill } from "@/modules/dashboards/builtins";
import { DashboardError } from "@/modules/dashboards/errors";
import { isSalesBuiltin } from "@/modules/dashboards/sales-cycle";
import { salesListTitle } from "../../panels/sales-cycle";
import { getDashboard } from "@/modules/dashboards/service";
import { filterHref } from "../../filter-bar";
import { FILTER_PARAMS, filtersFromSearch } from "@/modules/dashboards/spec";
import { builtinContext, resolveFilters, widgetHints, widgetQuery } from "@/modules/dashboards/widgets";
import { listReportRecords } from "@/modules/reporting/aggregate";
import { ReportError } from "@/modules/reporting/errors";
import { getSettings } from "@/modules/settings/registry";
import { HeadBand } from "@brand/react/Frame";
import { PageHeader } from "@brand/react/feedback";

export const dynamic = "force-dynamic";
export const metadata = { title: "Dashboard records" };

const PAGE_SIZE = 50;

/**
 * The records behind one number of a dashboard: the same widget, run with the
 * same filters, listing what it counted, so the list always holds exactly as
 * many rows as the number said (Bastian's PRD, section 6, "Click through"). A
 * Sales cycle number lists its read model's drill (`key`, and a line's step
 * by its first day in `bucket`). Each row is drawn in the Leads list's shape:
 * the face of the record it opens, its company, stage and owner
 * (`recordFaces`, read beside the list so the list itself is unchanged).
 */
export default async function DashboardRecordsPage({
  params,
  searchParams,
}: {
  params: Promise<{ dashboardId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const viewer = { id: user.id, role: user.role };
  const { dashboardId } = await params;
  const query = await searchParams;
  const one = (key: string) => {
    const raw = query[key];
    return Array.isArray(raw) ? raw[raw.length - 1] : raw;
  };
  let dashboard;
  try {
    dashboard = await getDashboard(db, dashboardId, viewer);
  } catch (err) {
    if (err instanceof DashboardError) notFound();
    throw err;
  }
  const widget = dashboard.widgets.find((w) => w.id === one("widget"));
  const sales = widget?.kind === "builtin" && isSalesBuiltin(widget.config.builtin) ? widget : null;
  if (!widget || (widget.kind !== "report" && !sales)) notFound();

  const [t, tl] = await Promise.all([getTranslations("dashboards"), getTranslations("leads")]);
  const { fiscalYearStartMonth, leadStageLabels, gravatarPhotos } = await getSettings(db);
  const now = new Date();
  const resolved = resolveFilters(
    { ...dashboard.filters, ...filtersFromSearch(query) },
    { userId: user.id, now, fiscalYearStartMonth },
  );
  const page = Math.max(1, Number(one("page")) || 1);
  // Back to the dashboard as it was filtered when the number was clicked.
  // A repeated filter (several reps, several lead sources) keeps every value.
  const back = filterHref(`/dashboard/${dashboard.id}`, Object.fromEntries([...FILTER_PARAMS, "tab"].map((key) => [key, query[key]])));
  const pick = {
    ...(one("other") === "1" ? { other: true as const } : {}),
    ...(one("none") === "1" ? { key: null } : {}),
    ...(one("key") !== undefined ? { key: one("key") } : {}),
    ...(one("bucket") ? { bucket: one("bucket") } : {}),
  };
  let records: {
    total: number;
    rows: Array<{ id: string; label: string; href?: string | null; at?: string; detail?: string }>;
    /** A Sales cycle line's step: its days. */
    step?: { from: string; to: string };
  };
  try {
    if (sales) {
      // The drill answers the whole list; a page of it is shown.
      const ctx = builtinContext({ db, userId: user.id, resolved, now, cache: new Map() });
      const all = await salesDrill(sales, ctx, one("key") ?? "", one("bucket"));
      records = {
        total: all.total,
        rows: all.rows
          .slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
          .map((row) => ({ id: row.id, label: row.name, href: row.href, at: row.at, ...(row.detail ? { detail: row.detail } : {}) })),
        ...(all.step ? { step: all.step } : {}),
      };
    } else if (widget.kind === "report") {
      // A list widget's "See all" keeps its order.
      const order = widget.config.orderBy ? { orderBy: widget.config.orderBy } : {};
      records = await listReportRecords(db, widgetQuery(widget, resolved), { ...pick, ...order, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }, {
        userId: user.id,
        currency: resolved.currency,
        now,
      });
    } else notFound();
  } catch (err) {
    if (err instanceof ReportError) {
      return (
        <div className="mx-auto w-full max-w-[1360px] space-y-5">
          <RecordsHeader title={widget.title} line={dashboard.name} back={back} backLabel={t("backTo", { name: dashboard.name })} />
          <p role="alert" className="rounded-xl border border-border border-l-2 border-l-[var(--fx-warn)] bg-[var(--fx-surface)] px-4 py-3 text-sm">
            {err.message}
          </p>
        </div>
      );
    }
    throw err;
  }

  const faces = await recordFaces(db, records.rows.map((row) => row.href));
  const shown = records.rows.map((row) => {
    const face = row.href ? faces.get(row.href) : undefined;
    // The row is the record its link opens (a lead, an opportunity), or about
    // one (a call, a task, a meeting), which then lends it its face.
    return { row, face, own: Boolean(face && faceOf(row.href)?.id === row.id) };
  });
  const showCompany = shown.some(({ face }) => face?.company && face.kind !== "company");
  const showStage = shown.some(({ face, own }) => own && face?.stage);
  const showOwner = shown.some(({ face, own }) => own && face && face.kind !== "contact");
  // Which clock the number read, as its card said: the dashboard's dates, its own period, or now.
  const hints = widget.kind === "unparsed" ? [] : widgetHints(widget, resolved);
  const when = hints.includes("live")
    ? t("hints.live")
    : hints.includes("own_period")
      ? t("hints.own_period")
      : datesLabel({ from: businessWallClock(resolved.window.from, "00:00"), to: businessWallClock(resolved.window.to, "00:00") }, now);
  const title = sales ? await salesListTitle(widget.title, one("key") ?? "", records.step) : widget.title;

  const pager = <Pager path={`/dashboard/${dashboard.id}/records`} param="page" page={page} pageSize={PAGE_SIZE} total={records.total} shown={records.rows.length} />;

  return (
    <div className="fit-view mx-auto w-full max-w-[1360px]">
      <RecordsHeader
        title={title}
        // A step of a line names its own days in the title.
        line={records.step ? dashboard.name : `${dashboard.name} · ${when}`}
        back={back}
        backLabel={t("backTo", { name: dashboard.name })}
      />
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 text-xs text-muted-foreground">
        <p>
          <strong className="font-medium text-foreground">{t("recordsCount", { count: records.total })}</strong> · {t("recordsHint")}
        </p>
      </div>
      {records.rows.length === 0 ? (
        <>
          <EmptyState title={t("noRecords")} hint={t("noRecordsHint")} />
          {pager}
        </>
      ) : (
        // Every second line is `fx-cell-sub`, in rows of one height whatever
        // the record carries (an empty one takes no room).
        <Table className="fx-table-stack table-fixed" footer={pager}>
          <thead>
            <tr>
              <Th className="w-[34%]">{t("records.record")}</Th>
              {showCompany ? <Th className="w-[24%]">{t("records.company")}</Th> : null}
              {showStage ? <Th className="w-[16%]">{t("records.stage")}</Th> : null}
              {showOwner ? <Th className="fx-col-secondary w-[13%]">{t("records.owner")}</Th> : null}
              <Th className="w-[13%]">{t("records.when")}</Th>
            </tr>
          </thead>
          <tbody>
            {shown.map(({ row, face, own }) => (
              <tr key={row.id}>
                <Td className="fx-cell-primary">
                  <span className="flex min-w-0 items-center gap-3">
                    <Face face={face} label={row.label} />
                    <span className="min-w-0 flex-1">
                      {row.href ? (
                        <Link href={row.href} className="row-link block truncate font-semibold hover:text-accent-700">
                          {row.label}
                        </Link>
                      ) : (
                        <span className="block truncate font-semibold">{row.label}</span>
                      )}
                      <span className="fx-cell-sub block truncate text-xs text-muted-foreground max-sm:hidden">
                        {row.detail ?? (own ? face?.detail : face?.name) ?? ""}
                      </span>
                    </span>
                  </span>
                </Td>
                {showCompany ? (
                  <Td>
                    {face?.company && face.kind !== "company" ? (
                      <span className="flex min-w-0 items-center gap-2.5">
                        <CompanyMark name={face.company.name} image={face.company.logo} size="sm" />
                        <span className="min-w-0">
                          <Link href={`/companies/${face.company.id}`} className="block truncate hover:text-accent-700">
                            {face.company.name}
                          </Link>
                          <span className="fx-cell-sub block truncate text-xs text-muted-foreground max-sm:hidden">{face.company.location ?? ""}</span>
                        </span>
                      </span>
                    ) : (
                      <NoValue />
                    )}
                  </Td>
                ) : null}
                {showStage ? (
                  <Td>{own && face?.stage ? <StageBadge stage={face.stage} label={(slug) => stageLabel(leadStageLabels, slug, (k) => tl(`statuses.${k}`))} /> : null}</Td>
                ) : null}
                {showOwner ? (
                  <Td className="fx-col-secondary">
                    {own && face && face.kind !== "contact" ? (
                      face.owner ? (
                        <Person name={face.owner.name} image={personAvatar(null, face.owner.email, gravatarPhotos)} size="xs">
                          <span className="truncate">{face.owner.name}</span>
                        </Person>
                      ) : (
                        <span className="text-xs text-muted-foreground">{t("records.unassigned")}</span>
                      )
                    ) : null}
                  </Td>
                ) : null}
                <Td className="text-xs text-muted-foreground">
                  {row.at ? (
                    <span className="whitespace-nowrap tabular-nums text-foreground/80">{formatDateTime(new Date(row.at))}</span>
                  ) : own && face ? (
                    <span title={formatDateTime(face.createdAt)}>{t("records.added", { when: timeAgo(face.createdAt) })}</span>
                  ) : null}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}

/** The list's head: what it lists, from which dashboard and dates, and the way back to it. */
function RecordsHeader({ title, line, back, backLabel }: { title: string; line: string; back: string; backLabel: string }) {
  return (
    // A list of the records behind one card: a collection.
    <HeadBand composition="collection">
      <PageHeader
        title={<span className="[overflow-wrap:anywhere]">{title}</span>}
        description={line}
        actions={
          <LinkButton href={back} variant="secondary">
            {backLabel}
          </LinkButton>
        }
      />
    </HeadBand>
  );
}

/** A person's face, or the logo of the company an opportunity or a company is. */
function Face({ face, label }: { face?: RecordFace; label: string }) {
  if (face && (face.kind === "deal" || face.kind === "company")) {
    return <CompanyMark name={face.company?.name ?? face.name} image={face.company?.logo} size="md" />;
  }
  return <Avatar name={face?.name ?? label} image={face?.photo} size="md" />;
}

const DEAL_TONE: Record<string, BadgeTone> = { won: "green", lost: "red" };

function StageBadge({ stage, label }: { stage: NonNullable<RecordFace["stage"]>; label: (slug: string) => string }) {
  if ("lead" in stage) {
    return (
      <Badge tone={leadStatusTone(stage.lead as Lead["status"])} className="fx-chip-dot">
        {label(stage.lead)}
      </Badge>
    );
  }
  return (
    <Badge tone={DEAL_TONE[stage.status] ?? "accent"} className={cx("fx-chip-dot max-w-full")}>
      <span className="truncate">{stage.name}</span>
    </Badge>
  );
}
