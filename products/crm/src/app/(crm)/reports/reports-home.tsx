import Link from "next/link";
import { formatDate } from "@/components/ui";
import { getTranslations } from "next-intl/server";
import { ArrowUpRight, FileBarChart, Phone } from "lucide-react";
import { db } from "@/db/client";
import { getSettings } from "@/modules/settings/registry";
import { SALES_CYCLE } from "@/modules/dashboards/sales-cycle";
import { listDashboards, type ListedDashboard, type Viewer } from "@/modules/dashboards/service";
import { templates } from "@/modules/dashboards/templates";
import { NewReportButton, TemplateCard } from "./new-report";
import { HeadBand } from "@brand/react/Frame";
import { PageHeader } from "@brand/react/feedback";

/** The templates a sales lead starts from first (Bastian's answers); the rest follow under "More templates". */
const FIRST = ["sales_activity", "outreach_effectiveness", "pipeline", "lead_sources", "rep_performance"];

/**
 * Reports' home (Bastian: "I would prefer to configure the report for
 * the weekly standup, or any other occasion myself on Fennec"; Dorian:
 * "a page to configure or generate reports"). A report is a dashboard, one
 * model: this lists the viewer's own and the ones shared with the team, starts
 * a new one blank or from a template, and leads to the call log. Nothing is counted here, so it opens at once.
 */
export async function ReportsHome({ viewer }: { viewer: Viewer }) {
  const [t, list, settings] = await Promise.all([getTranslations("reports.home"), listDashboards(db, viewer), getSettings(db)]);
  const all = templates(settings).filter((template) => template.key !== SALES_CYCLE);
  const first = FIRST.map((key) => all.find((template) => template.key === key)!).filter(Boolean);
  const more = all.filter((template) => !FIRST.includes(template.key));
  const mine = list.filter((d) => d.mine);
  const shared = list.filter((d) => !d.mine);

  const row = (d: ListedDashboard) => (
    <li key={d.id}>
      <Link href={`/dashboard/${d.id}`} className="flex items-center justify-between gap-3 rounded-xl px-3 py-2.5 hover:bg-[var(--fx-hover,var(--fx-accent-soft))]">
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium [overflow-wrap:anywhere]">{d.name}</span>
          <span className="block text-xs text-muted-foreground">
            {[d.mine ? t(`visibility.${d.visibility}`) : t("sharedBy", { name: d.ownerName ?? t("someone") }), t("updated", { date: formatDate(d.updatedAt) })]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </span>
        <ArrowUpRight size={16} aria-hidden className="shrink-0 text-accent-700" />
      </Link>
    </li>
  );

  return (
    <div className="mx-auto w-full max-w-[1360px] space-y-6">
      <HeadBand composition="overview">
        <PageHeader
          title={t("title")}
          description={t("subtitle")}
          actions={<NewReportButton />}
        />
      </HeadBand>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section aria-labelledby="my-reports" className="rounded-xl border border-border bg-card p-4">
          <h2 id="my-reports" className="mb-2 text-base font-semibold">{t("mine")}</h2>
          {mine.length > 0 ? <ul className="-mx-1 space-y-0.5">{mine.map(row)}</ul> : <p className="text-sm text-muted-foreground">{t("noneYet")}</p>}
        </section>
        <section aria-labelledby="team-reports" className="rounded-xl border border-border bg-card p-4">
          <h2 id="team-reports" className="mb-2 text-base font-semibold">{t("team")}</h2>
          <ul className="-mx-1 space-y-0.5">
            {shared.map(row)}
            <li>
              <Link href={`/dashboard/${SALES_CYCLE}`} className="flex items-center justify-between gap-3 rounded-xl px-3 py-2.5 hover:bg-[var(--fx-hover,var(--fx-accent-soft))]">
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{t("salesCycle")}</span>
                  <span className="block text-xs text-muted-foreground">{t("salesCycleLine")}</span>
                </span>
                <ArrowUpRight size={16} aria-hidden className="shrink-0 text-accent-700" />
              </Link>
            </li>
          </ul>
        </section>
      </div>

      <section aria-labelledby="templates">
        <h2 id="templates" className="text-base font-semibold">{t("templates")}</h2>
        <p className="mb-3 text-xs text-muted-foreground">{t("templatesHint")}</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
          {first.map((template) => (
            <TemplateCard key={template.key} templateKey={template.key} name={template.name} description={template.description} />
          ))}
        </div>
        {more.length > 0 ? (
          <details className="mt-3">
            <summary className="cursor-pointer text-sm font-medium text-muted-foreground hover:text-foreground">{t("moreTemplates")}</summary>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {more.map((template) => (
                <TemplateCard key={template.key} templateKey={template.key} name={template.name} description={template.description} />
              ))}
            </div>
          </details>
        ) : null}
      </section>

      <Link href="/reports?tab=calls" className="flex items-start gap-3 rounded-xl border border-border bg-card p-4 hover:bg-[var(--fx-hover,var(--fx-accent-soft))] sm:max-w-sm">
        <Phone size={18} aria-hidden className="mt-0.5 shrink-0 text-[var(--viz-focus)]" />
        <span className="min-w-0">
          <span className="block text-sm font-semibold">{t("list.calls")}</span>
          <span className="block text-xs text-muted-foreground">{t("listLine.calls")}</span>
        </span>
      </Link>
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <FileBarChart size={14} aria-hidden />
        {t("footnote")}
      </p>
    </div>
  );
}
