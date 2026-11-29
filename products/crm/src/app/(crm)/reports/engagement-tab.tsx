import Link from "next/link";
import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { asc, desc, eq, sql } from "drizzle-orm";
import { ArrowLeftRight, Flame, Trophy } from "lucide-react";
import { env, features } from "@/config/env";
import { db } from "@/db/client";
import { companies, companyEngagement } from "@/db/schema";
import { companyLogo } from "@/modules/brand-kit/logo";
import { getSettings } from "@/modules/settings/registry";
import { isTestCompany } from "@/modules/test-records/service";
import { Badge, Card, NoValue, timeAgo } from "@/components/ui";
import { CompanyMark } from "@/components/company-mark";
import { FluidStackBar } from "@brand/react/FluidCharts";
import { EmptyState } from "@brand/react/feedback";
import { PagerLinks } from "@/components/pager-links";
import { CardHead } from "./report-ui";
import { ChartTips } from "./chart-tip";
import { Scatter, SplitBar, shade } from "./viz";
import { clampPage, pageCount, reportsHref, type ParsedReportParams } from "./params";

/**
 * Engagement by company: the shape of the workspace's two-way email traffic,
 * then the accounts with the most of it.
 *
 * The window is the worker's, not the page's: `company_engagement` is a rollup
 * whose columns are named `*90d`, so the page's dates do not reach it, and the
 * page says "Last 90 days" where its date control would sit. An empty rollup is
 * what a CRM with no Google service account looks like, and the tab says so.
 */

export async function EngagementTab({ parsed, pageSize, bandsEdit }: { parsed: ParsedReportParams; pageSize: number; /** An admin's pencil on the score bands (REP-13, INT-16), from the page. */ bandsEdit?: ReactNode }) {
  const [t, tv, tc, settings] = await Promise.all([getTranslations("reports"), getTranslations("reports.viz"), getTranslations("common"), getSettings(db)]);
  // The score bands, as one definition: the row badge and the band buckets read the same two numbers,
  // and "quiet" is an account we still mail that stopped replying. The team's (REP-13, the configuration plan's Day 6).
  const { hot: HOT, warm: WARM } = settings.engagementBands;
  const QUIET_DAYS = settings.engagementQuietDays;
  const { engPage, current } = parsed;
  // A test company is left out of the table and every figure over it, so the
  // pager is clamped against the same set.
  const notTest = sql`NOT ${isTestCompany(companyEngagement.companyId)}`;
  const [rows, dots, totalsRows] = await Promise.all([
    db
      .select({
        companyId: companyEngagement.companyId,
        companyName: companies.name,
        brandKit: companies.brandKit,
        messages90d: companyEngagement.messages90d,
        inbound90d: companyEngagement.inbound90d,
        outbound90d: companyEngagement.outbound90d,
        lastInboundAt: companyEngagement.lastInboundAt,
        lastOutboundAt: companyEngagement.lastOutboundAt,
        score: companyEngagement.score,
      })
      .from(companyEngagement)
      .innerJoin(companies, eq(companyEngagement.companyId, companies.id))
      .where(notTest)
      // The score is capped at 100, so the busiest accounts tie at the top;
      // ending on the primary key makes the order total over an OFFSET.
      .orderBy(desc(companyEngagement.score), desc(companyEngagement.messages90d), asc(companyEngagement.companyId))
      .limit(pageSize)
      .offset((engPage - 1) * pageSize),
    // Every account's two counts for the scatter, the busiest first; past 200
    // dots a picture stops being readable, and the table below has them all.
    db
      .select({
        companyId: companyEngagement.companyId,
        companyName: companies.name,
        inbound90d: companyEngagement.inbound90d,
        outbound90d: companyEngagement.outbound90d,
      })
      .from(companyEngagement)
      .innerJoin(companies, eq(companyEngagement.companyId, companies.id))
      .where(notTest)
      .orderBy(desc(companyEngagement.messages90d), asc(companyEngagement.companyId))
      .limit(200),
    // Every figure above the table is the whole rollup, one row per company.
    db
      .select({
        accounts: sql<number>`count(*)::int`,
        twoWay: sql<number>`(count(*) filter (where ${companyEngagement.inbound90d} > 0))::int`,
        inbound: sql<number>`coalesce(sum(${companyEngagement.inbound90d}), 0)::int`,
        outbound: sql<number>`coalesce(sum(${companyEngagement.outbound90d}), 0)::int`,
        hot: sql<number>`(count(*) filter (where ${companyEngagement.score} >= ${HOT}))::int`,
        warm: sql<number>`(count(*) filter (where ${companyEngagement.score} >= ${WARM} and ${companyEngagement.score} < ${HOT}))::int`,
        cold: sql<number>`(count(*) filter (where ${companyEngagement.score} < ${WARM}))::int`,
        quiet: sql<number>`(count(*) filter (where ${companyEngagement.outbound90d} > 0 and (${companyEngagement.lastInboundAt} is null or ${companyEngagement.lastInboundAt} < now() - make_interval(days => ${QUIET_DAYS}))))::int`,
      })
      .from(companyEngagement)
      .where(notTest),
  ]);

  const totals = totalsRows[0] ?? { accounts: 0, twoWay: 0, inbound: 0, outbound: 0, hot: 0, warm: 0, cold: 0, quiet: 0 };

  // Past the end lands on the last page that has rows, clamped against the rollup.
  const at = clampPage(engPage, totals.accounts, pageSize);
  if (at !== engPage) redirect(reportsHref(current, { engPage: at > 1 ? String(at) : undefined }));

  if (totals.accounts === 0) {
    // What is missing, by the rollup's own predicate. No link: what fills it is
    // a service-account key on the server, and no screen sets that.
    const hint = !features.engagementRollup()
      ? t("engagementEmptyHintOff")
      : env().GOOGLE_PROVIDER === "mock" || env().MICROSOFT_PROVIDER === "mock"
        ? t("engagementEmptyHintMock", { variable: env().GOOGLE_PROVIDER === "mock" ? "GOOGLE_PROVIDER" : "MICROSOFT_PROVIDER" })
        : t("engagementEmptyHint");
    return <EmptyState fox="sniff" title={t("engagementEmpty")} hint={hint} />;
  }

  const quietBefore = new Date(Date.now() - QUIET_DAYS * 86_400_000);
  // Accounts with the same two counts share a dot, drawn larger for each one on it.
  const spots: Array<{ x: number; y: number; ids: string[]; names: string[] }> = [];
  for (const d of dots) {
    const spot = spots.find((p) => p.x === d.outbound90d && p.y === d.inbound90d);
    if (spot) { spot.ids.push(d.companyId); spot.names.push(d.companyName); }
    else spots.push({ x: d.outbound90d, y: d.inbound90d, ids: [d.companyId], names: [d.companyName] });
  }

  return (
    <ChartTips className="space-y-6">
      <p className="text-[15px] leading-relaxed">
        {tv.rich("engagement.headline", {
          accounts: totals.accounts,
          twoWay: totals.twoWay,
          quiet: totals.quiet,
          days: QUIET_DAYS,
          b: (chunks) => <strong className="font-semibold tabular-nums">{chunks}</strong>,
        })}
      </p>

      {/* The two proportions the table makes a reader compute: whether we are
          in conversations or broadcasting, account by account, and how the
          book is spread over the score bands. */}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card className="overflow-hidden">
          <CardHead level={3} icon={ArrowLeftRight} title={tv("engagement.scatterTitle")} aside={<span className="text-xs text-muted-foreground">{t("engagementWindow")}</span>} />
          <div className="space-y-3 px-5 py-5">
            {totals.inbound + totals.outbound > 0 ? (
              <Scatter
                xLabel={tv("engagement.sent")}
                yLabel={tv("engagement.received")}
                evenLabel={tv("engagement.even")}
                points={spots.map((spot, i) => ({
                  key: `${spot.x}:${spot.y}`,
                  x: spot.x,
                  y: spot.y,
                  weight: spot.names.length,
                  // One account opens its page; several on one spot say who on hover.
                  href: spot.names.length === 1 ? `/companies/${spot.ids[0]}` : undefined,
                  tip: tv("engagement.tip", { name: spot.names.length > 3 ? `${spot.names.slice(0, 3).join(", ")} +${spot.names.length - 3}` : spot.names.join(", "), inbound: spot.y, outbound: spot.x }),
                  // The three busiest carry their names; the rest say theirs on hover.
                  label: i < 3 && spot.names.length === 1 ? spot.names[0] : undefined,
                }))}
              />
            ) : (
              // The rollup keeps a company's row after its traffic ages out of the window.
              <p className="text-sm text-muted-foreground">{t("engagementMixEmpty")}</p>
            )}
            <p className="text-xs text-muted-foreground">{tv("engagement.scatterHint")}</p>
          </div>
        </Card>
        <Card className="self-start overflow-hidden">
          <CardHead level={3} icon={Flame} title={t("engagementBandsTitle")} aside={bandsEdit} />
          <div className="space-y-5 px-5 py-5">
            <SplitBar
              label={t("engagementBandsTitle")}
              parts={[
                // Ordered bands: one hue, darker for hotter.
                { key: "hot", label: t("engagementBand.hot", { hot: HOT }), count: totals.hot, tone: "focus" },
                { key: "warm", label: t("engagementBand.warm", { warm: WARM, below: HOT - 1 }), count: totals.warm, tone: "focus", color: shade(0.45) },
                { key: "cold", label: t("engagementBand.cold", { warm: WARM }), count: totals.cold, tone: "rest" },
              ]}
            />
            <div>
              <h4 className="mb-3 text-xs font-semibold text-muted-foreground">{t("engagementMixTitle")}</h4>
              <SplitBar
                label={t("engagementMixTitle")}
                parts={[
                  { key: "in", label: t("engagementTable.inbound"), count: totals.inbound, tone: "focus" },
                  { key: "out", label: t("engagementTable.outbound"), count: totals.outbound, tone: "rest" },
                ]}
              />
            </div>
          </div>
        </Card>
      </div>

      <Card className="overflow-hidden">
        <CardHead icon={Trophy} title={t("engagementTableTitle")} aside={<span className="text-xs text-muted-foreground">{t("engagementTop", { shown: rows.length, total: totals.accounts })}</span>} />
        {/* The page of accounts scrolls inside the card under its own head. */}
        <div className="max-h-[560px] overflow-auto overscroll-contain">
          <table className="fx-table">
            <thead>
              <tr>
                <th scope="col">{t("engagementTable.company")}</th>
                <th scope="col">{t("engagementTable.traffic")}</th>
                <th scope="col">{t("engagementTable.messages")}</th>
                <th scope="col">{t("engagementTable.lastTouch")}</th>
                <th scope="col">{t("engagementTable.score")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const lastTouch =
                  [row.lastInboundAt, row.lastOutboundAt].filter((d): d is Date => d !== null).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
                const quiet = row.outbound90d > 0 && (!row.lastInboundAt || row.lastInboundAt < quietBefore);
                return (
                  <tr key={row.companyId}>
                    <td className="font-medium">
                      <Link href={`/companies/${row.companyId}`} className="inline-flex min-w-0 items-center gap-2 text-foreground hover:text-accent-700">
                        <CompanyMark name={row.companyName} image={companyLogo(row.brandKit)} size="xs" />
                        <span className="truncate">{row.companyName}</span>
                      </Link>
                    </td>
                    {/* The ratio is the signal, so it is drawn, with both figures beside it. */}
                    <td className="min-w-44">
                      <FluidStackBar
                        height="sm"
                        legend={false}
                        parts={[
                          { key: "in", label: t("engagementTable.inbound"), value: row.inbound90d, tone: "accent" },
                          { key: "out", label: t("engagementTable.outbound"), value: row.outbound90d, tone: "neutral" },
                        ]}
                      />
                      <p className="fx-cell-sub mt-1.5 text-xs tabular-nums text-muted-foreground">{t("engagementTraffic", { inbound: row.inbound90d, outbound: row.outbound90d })}</p>
                    </td>
                    <td className="tabular-nums">{row.messages90d}</td>
                    <td className="whitespace-nowrap">
                      <span className="tabular-nums">{lastTouch ? timeAgo(lastTouch) : <NoValue />}</span>
                      {quiet ? <Badge tone="warning" className="ml-2">{t("engagementQuietTag")}</Badge> : null}
                    </td>
                    <td>
                      {/* A cold account is quiet, not broken, so it is not painted as an error. */}
                      <Badge tone={row.score >= HOT ? "good" : row.score >= WARM ? "accent" : "neutral"}>{row.score}</Badge>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {/* The pager hides itself on a single page, so its strip hides with it. */}
        {totals.accounts > pageSize ? (
          <div className="border-t border-border px-5 py-3">
            <PagerLinks
              path="/reports"
              param="engPage"
              page={engPage}
              pageSize={pageSize}
              total={totals.accounts}
              shown={rows.length}
              label={tc("page", { page: engPage, pages: pageCount(totals.accounts, pageSize) })}
              hrefTemplate={reportsHref(current, { engPage: "{page}" })}
            />
          </div>
        ) : null}
      </Card>
    </ChartTips>
  );
}
