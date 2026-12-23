import { AutoRefresh } from "@/packages/brand/react/AutoRefresh";
import { Sparkline } from "@/packages/brand/react/Charts";
import { EmptyState } from "@/packages/brand/react/feedback";
import { FluidBarList } from "@/packages/brand/react/FluidCharts";
import { countryName } from "@/lib/analytics/geo";
import type { RightNow } from "@/lib/analytics/right-now";
import { RIGHT_NOW_WORDS } from "@/lib/analytics/words";

const n = (v: number) => v.toLocaleString("en-GB");

/** Never visitors for a site that counts views only. Counted on this server and lost on a restart. */
export function RightNowCard({ now, viewsOnly }: { now: RightNow; viewsOnly: boolean }) {
  return (
    <section className="growth-results-card growth-web-now" aria-labelledby="web-now">
      <AutoRefresh everyMs={30_000} />
      <header className="growth-results-card-head">
        <h2 id="web-now">{RIGHT_NOW_WORDS.title}</h2>
        <span>{RIGHT_NOW_WORDS.line}</span>
      </header>
      <div className="growth-web-now-figures">
        {viewsOnly ? null : (
          <p>
            <strong className="growth-web-now-number">{n(now.visitors)}</strong> <span>{RIGHT_NOW_WORDS.visitors}</span> <span className="growth-muted">({RIGHT_NOW_WORDS.visitorsHint})</span>
          </p>
        )}
        <p>
          <strong className="growth-web-now-number">{n(now.views)}</strong> <span>{RIGHT_NOW_WORDS.views}</span>
        </p>
        <Sparkline label="Page views by minute, the last 30 minutes" values={now.minutes} today />
      </div>
      {viewsOnly ? <p className="growth-muted">{RIGHT_NOW_WORDS.viewsOnly}</p> : null}
      {now.views ? (
        <div className="growth-web-parts">
          <section aria-label="Pages right now">
            <h3 className="growth-web-parts-title">Pages</h3>
            <FluidBarList rows={now.pages.map((p) => ({ label: p.name, value: p.views }))} />
          </section>
          <section aria-label="Sources right now">
            <h3 className="growth-web-parts-title">Sources</h3>
            <FluidBarList rows={now.sources.map((p) => ({ label: p.name, value: p.views }))} emptyLabel="No arrival in these minutes." />
          </section>
          <section aria-label="Countries right now">
            <h3 className="growth-web-parts-title">Countries</h3>
            <FluidBarList rows={now.countries.map((p) => ({ label: countryName(p.name), value: p.views }))} emptyLabel="None placed in these minutes." />
          </section>
        </div>
      ) : (
        <EmptyState bare headingLevel={3} title="Nobody on the site right now" hint="A page view in the last 30 minutes shows here, with where it came from." />
      )}
    </section>
  );
}
