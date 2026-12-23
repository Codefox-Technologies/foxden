import { SectionHead } from "@/packages/brand/react/Frame";
import { FluidBarList } from "@/packages/brand/react/FluidCharts";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { TOLD_OTHER, TOLD_WORDS_UNDER, type HowTheyHeard } from "@/lib/revenue/told";
import { TOLD_COPY } from "@/lib/revenue/words";

const n = (v: number) => v.toLocaleString("en-GB");
const pct = (part: number, whole: number) => `${Math.round((part / whole) * 100)}%`;

/** The same words once with how many wrote them, most written first; three at most, then how many more. */
function ownWords(words: readonly string[]): string {
  const counted = new Map<string, number>();
  for (const w of words) counted.set(w, (counted.get(w) ?? 0) + 1);
  const ranked = [...counted].sort((a, b) => b[1] - a[1]);
  const shown = ranked.slice(0, 3).map(([w, k]) => `"${w}"${k > 1 ? ` (${k})` : ""}`).join(", ");
  return shown + (ranked.length > 3 ? TOLD_COPY.moreWords(ranked.length - 3) : "");
}

/**
 * Two lists that are never blended and never credit. Under ten people, a list gives counts and words,
 * never a percentage.
 */
/** `note={false}` leaves the closing note to the page's own footnote. */
export function WhatTheyTold({ heard, note = true }: { heard: HowTheyHeard; note?: boolean }) {
  const { saw, told } = heard;
  const few = (people: number) => people < TOLD_WORDS_UNDER;
  return (
    <section className="growth-rv-told growth-results-section" aria-labelledby="growth-rv-told-title">
      <SectionHead id="growth-rv-told-title" title={TOLD_COPY.title} />
      <div className="growth-rv-told-part">
        <h3 className="growth-rv-told-head">
          {TOLD_COPY.saw} <span>{TOLD_COPY.sawCount(saw.people)}</span>
        </h3>
        <FluidBarList
          emptyLabel={TOLD_COPY.sawNone}
          rows={saw.rows.map((r) => ({
            label: r.label,
            value: r.people,
            valueLabel: few(saw.people) ? n(r.people) : `${n(r.people)} (${pct(r.people, saw.people)})`,
          }))}
        />
      </div>
      <div className="growth-rv-told-part">
        <h3 className="growth-rv-told-head">
          {TOLD_COPY.told} {told.people ? <span>{TOLD_COPY.toldCount(told.people)}</span> : null}
        </h3>
        {told.people === 0 ? (
          <p className="growth-muted">{TOLD_COPY.toldNone}</p>
        ) : few(told.people) ? (
          <ul className="growth-stack-tight growth-rv-touches">
            {told.answers.map((a, i) => (
              <li key={`${a.at.getTime()}-${i}`}>
                <span>{a.said}</span>
                <span className="growth-muted">
                  <LocalTime at={a.at.toISOString()} format="date" />
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <FluidBarList
            rows={told.rows.map((r) => ({
              label: r.label,
              value: r.people,
              valueLabel: `${n(r.people)} (${pct(r.people, told.people)})`,
              meta: r.label === TOLD_OTHER && r.words.length ? ownWords(r.words) : undefined,
            }))}
          />
        )}
      </div>
      {note ? <p className="growth-muted growth-rv-told-note">{TOLD_COPY.apart}</p> : null}
    </section>
  );
}
