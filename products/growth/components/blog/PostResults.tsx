import { dayWords } from "@/lib/time/words";
import { EmptyState } from "@/packages/brand/react/feedback";
import { FluidBarList } from "@/packages/brand/react/FluidCharts";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { CountriesCard } from "@/components/analytics/CountriesCard";
import { VisitorLine } from "@/components/pages/VisitorLine";
import type { CountryFileState } from "@/lib/analytics/geo-update";
import { PageDaysChart } from "@/components/pages/PageDaysChart";
import { figure } from "@/lib/audience/words";
import type { PostResults as Results } from "@/lib/blog/results";
import { RESULT_DAYS } from "@/lib/pages/results";
import { MoreAbout } from "@/components/shell/MoreAbout";

const SOURCE_WORDS: Record<string, { label: string; meta: string }> = { direct: { label: "Direct", meta: "No campaign tag, and no other site sent them" }, other: { label: "Other sources", meta: "Past 50 in a day" } };

export function PostResults({ results, href, countryFile, manager = false, live = true }: { results: Results; href: (days: number) => string; countryFile?: CountryFileState; manager?: boolean; live?: boolean }) {
  const { days, views, guideRequests, signups, confirmed, per100, byDay, sources, words } = results;
  const day = (d: string) => dayWords(d, { axis: true });
  const empty = views === 0 && signups === 0 && guideRequests === 0;
  return (
    <div className="growth-page-results">
      <div className="growth-actions">
        <SegmentedLinks label="Days" size="sm" value={String(days)} href={(v) => href(Number(v))} options={RESULT_DAYS.map((n) => ({ value: String(n), label: `${n} days` }))} />
      </div>
      {empty ? (
        <EmptyState bare headingLevel={3} title="No views in these days" hint={live ? "Views, guide requests, sign-ups and where the readers came from show here once people read the post." : "It is not live, so no new views come in."} />
      ) : (
        <>
          <p className="growth-page-results-line" data-results={days}>
            <b>{figure(views)}</b> {views === 1 ? "view" : "views"}, <b>{figure(guideRequests)}</b> {guideRequests === 1 ? "guide request" : "guide requests"} and <b>{figure(signups)}</b> {signups === 1 ? "sign-up" : "sign-ups"}
            {signups ? <> (<b>{figure(confirmed)}</b> confirmed)</> : null}
            {per100 === null || !guideRequests ? "." : <>: <b>{per100.toLocaleString("en-GB", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</b> requests for every 100 views.</>}
          </p>
          {results.visitors ? <VisitorLine visitors={results.visitors} /> : null}
          {/*
           * Two charts, not one: a day's sign-ups are a few to its views' hundreds, and would not show beside
           * them.
           */}
          <div className="growth-columns">
            <section className="growth-page-results-chart" aria-label="Views by day">
              <h3 className="growth-page-results-head">Views by day</h3>
              <PageDaysChart label={`Views by day, the last ${days} days`} days={byDay.map((d) => day(d.day))} name="Views" values={byDay.map((d) => d.views)} />
            </section>
            {signups ? (
              <section className="growth-page-results-chart" aria-label="Sign-ups by day">
                <h3 className="growth-page-results-head">Sign-ups by day</h3>
                <PageDaysChart label={`Sign-ups by day, the last ${days} days`} days={byDay.map((d) => day(d.day))} name="Sign-ups" values={byDay.map((d) => d.signups)} />
              </section>
            ) : null}
          </div>
          {sources.length ? (
            <section className="growth-page-sources" aria-labelledby="growth-post-sources-head">
              <h3 id="growth-post-sources-head" className="growth-page-results-head">
                Where the views came from
              </h3>
              <FluidBarList share rows={sources.map((s) => ({ label: SOURCE_WORDS[s.source]?.label ?? s.source, meta: SOURCE_WORDS[s.source]?.meta, value: s.views, valueLabel: figure(s.views) }))} />
            </section>
          ) : null}
          {results.countries && countryFile ? <CountriesCard frame="part" rows={results.countries} off={false} file={countryFile} manager={manager} /> : null}
        </>
      )}
      {empty ? null : (
      <MoreAbout title="What these figures count">
        <ul className="growth-page-results-words" aria-label="What the figures count">
          {words.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      </MoreAbout>
      )}
    </div>
  );
}
