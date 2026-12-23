import type { Metadata } from "next";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { dayWords, daySpanWords } from "@/lib/time/words";
import { Chip } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { FluidBarList } from "@/packages/brand/react/FluidCharts";
import { Link } from "@/packages/brand/react/Link";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { VisitsChart } from "@/components/analytics/website/VisitsChart";
import { CompanyMark } from "@/components/reader/CompanyMark";
import { ReaderFrame } from "@/components/reader/ReaderFrame";
import { DeadLink } from "@/components/reader/DeadLink";
import { Alert } from "@/packages/brand/react/Notice";
import { ScreenField, ScreenSubmit } from "@/packages/brand/react/ScreenField";
import { GEO_CREDIT } from "@/lib/analytics/geo";
import { periodWords } from "@/lib/analytics/period";
import { readerCompany } from "@/lib/campaigns/reader";
import { readerStyle } from "@/lib/campaigns/reader-look";
import { getDb } from "@/lib/db/client";
import { customerMetadata } from "@/lib/public/company-card";
import { moneyList } from "@/lib/revenue/money";
import { SharedRiders } from "@/components/reports/SharedRiders";
import { shareFigures } from "@/lib/results-share/figures";
import { shareRiders } from "@/lib/results-share/riders";
import { openShare, shareCookieName, shareCookieOpens } from "@/lib/results-share/public";
import { PERIOD_WORDS, SECTION_WORDS, SHARE_WORDS, type SharePeriod } from "@/lib/results-share/words";
import "@/components/results/results.css";
import "@/components/results/revenue/revenue.css";
import "@/components/analytics/website/website.css";
import "@/components/analytics/share/share.css";

export async function generateMetadata(): Promise<Metadata> {
  return { ...customerMetadata(await readerCompany(getDb()), "Results"), robots: { index: false, follow: false } };
}
export const dynamic = "force-dynamic";

const n = (v: number) => v.toLocaleString("en-GB");
const percent = (v: number) => `${v.toLocaleString("en-GB")}%`;
type Row = { label: string; value: number | string };
const bars = (rows: readonly Row[]) => rows.map((r) => (typeof r.value === "number" ? { label: r.label, value: r.value, valueLabel: n(r.value) } : { label: r.label, value: 0, valueLabel: r.value }));

/**
 * The door before it (`lib/results-share/door.ts`, run by the proxy) has already answered an unknown, ended,
 * busy or locked link; only the sections and periods the share allows are drawn. Nothing here links into Growth.
 */
export default async function SharePage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ period?: string; embed?: string; password?: string }> }) {
  const { token } = await params;
  const query = await searchParams;
  const db = getDb();
  const company = await readerCompany(db);
  const opened = await openShare(db, token);
  if (opened.kind !== "live") return <DeadLink company={company} next="shared" />;
  const share = opened.share;
  if (share.passwordHash && !shareCookieOpens(share, (await cookies()).get(shareCookieName(share))?.value)) {
    const foot = SHARE_WORDS.foot(company.name);
    if (query.password === "slow") return <ReaderFrame company={company} title={SHARE_WORDS.slow.title} intro={SHARE_WORDS.slow.body} />;
    const keep = new URLSearchParams({ ...(query.period ? { period: query.period } : {}), ...(query.embed === "1" ? { embed: "1" } : {}) }).toString();
    return (
      <ReaderFrame company={company} title={SHARE_WORDS.password.title} intro={SHARE_WORDS.password.body} foot={foot}>
        {query.password === "wrong" ? <Alert tone="warning">{SHARE_WORDS.wrong}</Alert> : query.password === "closed" ? <Alert tone="warning">{SHARE_WORDS.closed}</Alert> : null}
        {query.password === "closed" ? null : (
          <form method="post" action={`/share/${encodeURIComponent(token)}${keep ? `?${keep}` : ""}`} className="growth-signup-form">
            <ScreenField label="Password" name="password" type="password" autoComplete="current-password" />
            <ScreenSubmit pendingLabel="Opening…">Open</ScreenSubmit>
          </form>
        )}
      </ReaderFrame>
    );
  }
  const periods = share.periods as SharePeriod[];
  const period: SharePeriod = periods.includes(query.period as SharePeriod) ? (query.period as SharePeriod) : periods.includes("30d") ? "30d" : periods[0]!;
  const embed = query.embed === "1" && share.embed;
  const [f, riders] = await Promise.all([shareFigures(db, share, period), shareRiders(db, share, period)]);
  const day = (d: string) => dayWords(d, { axis: true });
  const href = (p: SharePeriod) => `/share/${encodeURIComponent(token)}?period=${p}${embed ? "&embed=1" : ""}`;
  const span = daySpanWords(f.from, f.to);
  const reached = f.goals ? f.goals.goals.filter((g) => g.reached !== 0) : [];
  const unreached = f.goals ? f.goals.goals.filter((g) => g.reached === 0) : [];
  return (
    <main className="growth-share growth-share-page" data-embed={embed || undefined} style={readerStyle(company.accent)}>
      {embed ? null : (
        <header className="growth-share-head">
          <CompanyMark company={company} />
          <div className="growth-share-title">
            <h1>
              Results<span className="fx-sr-only">{`, ${company.name}`}</span>
            </h1>
            <Chip size="sm">{SHARE_WORDS.readOnly}</Chip>
          </div>
        </header>
      )}
      <div className="growth-share-period">
        {periods.length > 1 ? <SegmentedLinks label="Period" value={period} href={href} options={periods.map((p) => ({ value: p, label: PERIOD_WORDS[p] }))} /> : <strong>{periodWords(period)}</strong>}
        <span>{`${span}, days midnight to midnight UTC`}</span>
      </div>
      {f.traffic ? (
        <Part id="traffic" title={SECTION_WORDS.traffic}>
          <p className="growth-share-lede">
            {f.traffic.visitors !== null ? (
              <>
                <strong>{n(f.traffic.visitors)}</strong> {f.traffic.visitors === 1 ? "visitor" : "visitors"} (told apart within a day) made{" "}
              </>
            ) : null}
            <strong>{n(f.traffic.visits)}</strong> {f.traffic.visits === 1 ? "visit" : "visits"} and <strong>{n(f.traffic.pageViews)}</strong> {f.traffic.pageViews === 1 ? "page\u00a0view" : "page\u00a0views"}
            {f.traffic.bounceRatePercent !== null ? (
              <>
                ; <strong>{percent(f.traffic.bounceRatePercent)}</strong> of visits saw one page.
              </>
            ) : (
              "."
            )}
          </p>
          <VisitsChart label="Visits by day" days={f.traffic.days.map((d) => day(d.day))} visits={f.traffic.days.map((d) => d.visits)} signups={null} before={null} marks={[]} />
          <div className="growth-web-parts">
            <section>
              <h3 className="growth-web-parts-title">Where visits came from</h3>
              <FluidBarList share emptyLabel="No visit in this period." rows={bars(f.traffic.channels)} />
            </section>
            <section>
              <h3 className="growth-web-parts-title">Campaigns</h3>
              <FluidBarList share emptyLabel="No campaign in this period." rows={bars(f.traffic.campaigns)} />
            </section>
          </div>
        </Part>
      ) : null}
      {f.pages ? (
        <Part id="pages" title={SECTION_WORDS.pages} note={[f.pages.all, f.pages.entry, f.pages.exit].some((rows) => rows.length >= 20) ? "The top 20" : undefined}>
          <div className="growth-web-parts">
            {(
              [
                ["All pages", f.pages.all],
                ["Where visits started", f.pages.entry],
                ["Where visits ended", f.pages.exit],
              ] as const
            ).map(([title, rows]) => (
              <section key={title}>
                <h3 className="growth-web-parts-title">{title}</h3>
                <FluidBarList share emptyLabel="No page in this period." rows={bars(rows.filter((r) => r.value !== 0))} />
              </section>
            ))}
          </div>
        </Part>
      ) : null}
      {f.places ? (
        <Part id="places" title={SECTION_WORDS.places}>
          <div className="growth-web-parts">
            <section>
              <h3 className="growth-web-parts-title">Countries</h3>
              <FluidBarList share emptyLabel="No country in this period." rows={bars(f.places.countries)} />
              <p className="growth-muted">
                <Link href={GEO_CREDIT.href} external className="growth-reader-link">
                  {GEO_CREDIT.words}
                </Link>
              </p>
            </section>
            <section>
              <h3 className="growth-web-parts-title">Devices</h3>
              <FluidBarList share emptyLabel="No device in this period." rows={bars(f.places.devices)} />
            </section>
          </div>
        </Part>
      ) : null}
      {f.goals ? (
        <Part id="goals" title={SECTION_WORDS.goals}>
          {reached.length ? (
            <Table caption="Actions reached" density="compact" stack embedded>
              <THead>
                <Tr>
                  <Th>Action</Th>
                  <Th numeric>Reached</Th>
                  <Th numeric>Per 100 visits</Th>
                </Tr>
              </THead>
              <TBody>
                {reached.map((g, i) => (
                  <Tr key={`${i}:${g.name}`}>
                    <Td>{g.name}</Td>
                    <Td numeric label="Reached">
                      {n(g.reached)}
                    </Td>
                    <Td numeric label="Per 100 visits">
                      {g.per100 === null ? "None" : g.per100.toLocaleString("en-GB")}
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          ) : (
            <p className="growth-results-muted">{f.goals.goals.length ? "No action reached in this period." : "No action yet."}</p>
          )}
          {reached.length && unreached.length ? <p className="growth-results-muted">{`Not reached in this period: ${unreached.map((g) => g.name).join(", ")}.`}</p> : null}
          <h3 className="growth-web-parts-title">All actions</h3>
          <FluidBarList emptyLabel="No action in this period." rows={bars(f.goals.actions)} />
        </Part>
      ) : null}
      {f.revenue ? (
        <Part id="revenue" title={SECTION_WORDS.revenue} note={SHARE_WORDS.credit}>
          <p className="growth-share-lede">
            Won revenue that marketing touched: <strong>{moneyList(f.revenue.touched)}</strong>.
          </p>
          {(
            [
              ["Channel", f.revenue.byChannel],
              ["Campaign", f.revenue.byCampaign],
            ] as const
          ).map(([title, all]) => {
            const rows = all.filter((r) => r.credited.some((m) => m.minor !== 0));
            return rows.length ? (
              <Table key={title} caption={`Credited revenue by ${title.toLowerCase()}`} density="compact" stack embedded>
                <THead>
                  <Tr>
                    <Th>{title}</Th>
                    <Th numeric>Credited</Th>
                  </Tr>
                </THead>
                <TBody>
                  {rows.map((r) => (
                    <Tr key={r.name}>
                      <Td>{r.name}</Td>
                      <Td numeric label="Credited">
                        {moneyList(r.credited)}
                      </Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            ) : (
              <p key={title} className="growth-results-muted">{`No revenue credited to a ${title.toLowerCase()} in this period.`}</p>
            );
          })}
        </Part>
      ) : null}
      <SharedRiders riders={riders} Part={Part} />
      {f.traffic || f.pages || f.places || f.goals || f.revenue || riders.reports.length || riders.notes.length ? null : <p className="growth-results-muted">{SHARE_WORDS.nothing}</p>}
      <p className="growth-share-foot">{SHARE_WORDS.foot(company.name)}</p>
    </main>
  );
}

function Part({ id, title, note, children }: { id: string; title: string; note?: string; children: ReactNode }) {
  return (
    <section className="growth-share-part" aria-labelledby={`share-${id}`}>
      <SectionHead id={`share-${id}`} title={title} aside={note} />
      {children}
    </section>
  );
}
