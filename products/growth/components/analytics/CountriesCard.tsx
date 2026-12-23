import { buttonClass } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { MoreAbout } from "@/components/shell/MoreAbout";
import { FluidBarList } from "@/packages/brand/react/FluidCharts";
import { Link } from "@/packages/brand/react/Link";
import { SectionHead } from "@/packages/brand/react/Frame";
import { countryName, GEO_CREDIT } from "@/lib/analytics/geo";
import type { CountryFileState } from "@/lib/analytics/geo-update";
import { COUNTRY_WORDS } from "@/lib/analytics/words";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { monthWords } from "@/lib/time/words";
import { fetchCountryFileAction } from "./actions";

type Row = { country: string; views: number; visitors: number };

/**
 * Countries (analytics DESIGN 2A.2), on Website, a page's results and a post's: the top countries by visitors (by views
 * where nobody is told apart), regions under them while a site reads them, and DB-IP's credit line, which its licence
 * asks for wherever a country shows. Before the file has arrived it says so, with Try again for a person who can
 * manage Growth.
 */
export function CountriesCard({
  rows,
  regions,
  off,
  file,
  manager,
  frame,
}: {
  rows: readonly Row[];
  regions?: ReadonlyArray<Row & { region: string }> | null;
  off: boolean;
  file: CountryFileState;
  manager: boolean;
  frame: "card" | "section" | "part";
}) {
  const byVisitors = rows.some((r) => r.visitors > 0);
  const unit = byVisitors ? "visitors" : "views";
  const top = rows.filter((r) => (byVisitors ? r.visitors : r.views) > 0).slice(0, 10);
  const head = (
    <>
      <h2 id="web-countries">{COUNTRY_WORDS.title}</h2>
      <span>{off ? "" : `By ${unit}`}</span>
    </>
  );
  const body = off ? (
    <p className="growth-muted">{COUNTRY_WORDS.off}</p>
  ) : (
    <div className="growth-stack">
      {!file.month ? (
        <div className="growth-stack">
          <p className="growth-muted">{COUNTRY_WORDS.missing(null, null)}{file.checkedAt ? <> Last try <LocalTime at={file.checkedAt.toISOString()} />{file.trouble ? `, failed: ${file.trouble}` : ""}.</> : null}</p>
          {manager ? (
            <form action={fetchCountryFileAction}>
              <button type="submit" className={buttonClass({ variant: "secondary" })}>
                {COUNTRY_WORDS.tryAgain}
              </button>
            </form>
          ) : null}
        </div>
      ) : null}
      {top.length ? (
        <FluidBarList share rows={top.map((r) => ({ label: r.country ? countryName(r.country) : COUNTRY_WORDS.unknown, value: byVisitors ? r.visitors : r.views, valueLabel: (byVisitors ? r.visitors : r.views).toLocaleString("en-GB") }))} />
      ) : file.month ? (
        <EmptyState bare headingLevel={3} title="No visitor placed in these days" hint="A visit shows under its country once the country file places it." />
      ) : null}
      {regions?.length ? (
        <MoreAbout title={COUNTRY_WORDS.regions}>
          <FluidBarList limit={10} rows={regions.map((r) => ({ label: `${r.region}, ${countryName(r.country)}`, value: byVisitors ? r.visitors : r.views }))} />
        </MoreAbout>
      ) : null}
      {file.month && file.stale ? <p className="growth-muted">{COUNTRY_WORDS.stale(monthWords(file.month))}</p> : null}
      <p className="growth-muted">
        <Link href={GEO_CREDIT.href} external>
          {GEO_CREDIT.words}
        </Link>
      </p>
    </div>
  );
  if (frame === "part") {
    return (
      <section className="growth-page-sources" aria-labelledby="growth-page-countries-head">
        <h3 id="growth-page-countries-head" className="growth-page-results-head">
          {COUNTRY_WORDS.title}
        </h3>
        {body}
      </section>
    );
  }
  if (frame === "section") {
    return (
      <section className="growth-web-section" aria-labelledby="web-countries">
        <SectionHead id="web-countries" title={COUNTRY_WORDS.title} aside={off ? undefined : `By ${unit}`} />
        {body}
      </section>
    );
  }
  return (
    <section className="growth-results-card" aria-labelledby="web-countries">
      <header className="growth-results-card-head">{head}</header>
      {body}
    </section>
  );
}

/** "October 2026" from "2026-10". */
