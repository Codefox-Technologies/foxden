import { EmptyState } from "@/packages/brand/react/feedback";
import { FluidBarList } from "@/packages/brand/react/FluidCharts";
import { Link } from "@/packages/brand/react/Link";
import { countryName, GEO_CREDIT } from "@/lib/analytics/geo";
import { figure } from "@/lib/audience/words";
import type { LinkParts as Parts } from "@/lib/pages/link-parts";
import { LINK_CLICK_WORDS } from "@/lib/pages/words";
import { MoreAbout } from "@/components/shell/MoreAbout";
import "./pages.css";

/** DB-IP's credit is shown wherever a country shows. */
export function LinkParts({ parts, noCountries = false }: { parts: Parts; noCountries?: boolean }) {
  const rows = (list: ReadonlyArray<{ value: string; clicks: number }>, words: Record<string, string>) =>
    list.map((r) => ({ label: words[r.value] ?? r.value, value: r.clicks, valueLabel: figure(r.clicks) }));
  const empty = <p className="growth-muted">No clicks in this time.</p>;
  const countries = parts.countries.map((r) => ({ label: r.value === "unknown" ? LINK_CLICK_WORDS.country.unknown! : countryName(r.value), value: r.clicks, valueLabel: figure(r.clicks) }));
  // No click at all in the period: one empty state for the card, never one under each of the four parts.
  const none = !parts.from.length && !parts.devices.length && !parts.via.length && !countries.length;
  return (
    <div className="growth-stack">
      {none ? (
        <EmptyState bare headingLevel={3} title="No clicks in this time" hint="Where they came from, the device, scanned or opened, and the country show here once someone opens it." />
      ) : (
      <div className="growth-link-parts">
        <section aria-labelledby="link-from">
          <h3 id="link-from" className="growth-link-parts-title">Where from</h3>
          <FluidBarList share limit={6} rows={rows(parts.from, LINK_CLICK_WORDS.from)} emptyLabel={empty} />
        </section>
        <section aria-labelledby="link-device">
          <h3 id="link-device" className="growth-link-parts-title">Device</h3>
          <FluidBarList share rows={rows(parts.devices, LINK_CLICK_WORDS.device)} emptyLabel={empty} />
        </section>
        <section aria-labelledby="link-via">
          <h3 id="link-via" className="growth-link-parts-title">Scanned or opened</h3>
          <FluidBarList share rows={rows(parts.via, LINK_CLICK_WORDS.via)} emptyLabel={empty} />
        </section>
        <section aria-labelledby="link-country">
          <h3 id="link-country" className="growth-link-parts-title">Country</h3>
          {noCountries && !countries.length ? <p className="growth-muted">{LINK_CLICK_WORDS.countriesOff}</p> : <FluidBarList share limit={6} rows={countries} emptyLabel={<p className="growth-muted">No country counted in this time.</p>} />}
          {/* The country file's credit stays in sight wherever its countries are shown. */}
          {countries.length ? (
            <p className="growth-link-credit">
              <Link href={GEO_CREDIT.href} external>
                {GEO_CREDIT.words}
              </Link>
            </p>
          ) : null}
        </section>
      </div>
      )}
      <MoreAbout title="What these figures count">
        <ul className="growth-link-notes">
          {LINK_CLICK_WORDS.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      </MoreAbout>
    </div>
  );
}
