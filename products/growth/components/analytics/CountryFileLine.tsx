import { buttonClass } from "@/packages/brand/react/controls";
import { Facts } from "@/packages/brand/react/Frame";
import { Link } from "@/packages/brand/react/Link";
import { GEO_CREDIT } from "@/lib/analytics/geo";
import type { CountryFileState } from "@/lib/analytics/geo-update";
import { COUNTRY_WORDS } from "@/lib/analytics/words";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { monthWords } from "@/lib/time/words";
import { fetchCountryFileAction } from "./actions";


export function CountryFileLine({ file, manager }: { file: CountryFileState; manager: boolean }) {
  return (
    <div className="growth-stack">
      <Facts
        columns={2}
        items={[
          { label: "Country file", value: file.month ? `DB-IP, ${monthWords(file.month)}` : "Not here yet" },
          { label: "Last try", value: file.checkedAt ? <><LocalTime at={file.checkedAt.toISOString()} />{file.trouble ? `: ${file.trouble}` : ""}</> : "None yet" },
        ]}
      />
      {!file.month ? <p className="growth-muted">{COUNTRY_WORDS.missing(null, null)}</p> : file.stale ? <p className="growth-muted">{COUNTRY_WORDS.stale(monthWords(file.month))}</p> : null}
      {manager && (!file.month || file.trouble || file.stale) ? (
        <form action={fetchCountryFileAction}>
          <button type="submit" className={buttonClass({ variant: "secondary" })}>
            {COUNTRY_WORDS.tryAgain}
          </button>
        </form>
      ) : null}
      <p className="growth-muted">
        {COUNTRY_WORDS.regionsMemory}{" "}
        <Link href={GEO_CREDIT.href} external>
          {GEO_CREDIT.words}
        </Link>
      </p>
    </div>
  );
}
