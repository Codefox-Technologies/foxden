
/** What it does beyond sending email is read here, before anyone releases it. */
export function BeforeItStarts({
  started,
  blocking,
  advice,
  cohort,
  changes,
  positions,
  effects = [],
}: {
  started: boolean;
  blocking: readonly string[];
  advice: readonly string[];
  cohort: number | null;
  changes: readonly string[];
  positions: { move: number; stay: number } | null;
  effects?: readonly string[];
}) {
  const title = started ? "Before it goes live" : "Before it starts";
  const moving = positions !== null && positions.move + positions.stay > 0;
  const nothing = !blocking.length && !advice.length && cohort === null && !changes.length && !moving && !effects.length;
  return (
    <div className="growth-stack-tight">
      <h3 className="growth-ins-label">{title}</h3>
      {nothing ? <p className="growth-ins-p">{started ? "It can go live as it is." : "It can start as it is: people enter as its trigger says, one at a time."}</p> : null}
      {blocking.length ? (
        <Part label={blocking.length === 1 ? "1 thing stops it" : `${blocking.length} things stop it`} items={blocking} stops />
      ) : null}
      {cohort !== null ? <p className="growth-ins-p">{cohort === 1 ? "1 person would" : `${cohort.toLocaleString("en-GB")} people would`} enter at once.</p> : null}
      {changes.length ? <Part label="What publishing changes" items={changes} /> : null}
      {moving ? (
        <p className="growth-ins-p">
          {positions.move + positions.stay} {positions.move + positions.stay === 1 ? "person is" : "people are"} in it: {positions.move} can move to the new path where they stand, {positions.stay}{" "}
          {positions.stay === 1 ? "is" : "are"} at a step it removes, or would miss an email they are due, and will finish on the path they started. Nobody gets an email twice.
        </p>
      ) : null}
      {effects.length ? <Part label="Beyond email" items={effects} /> : null}
      {advice.length ? <Part label="Worth a look" items={advice} /> : null}
    </div>
  );
}

const curly = (s: string) => s.replace(/"([^"]*)"/g, "\u201c$1\u201d");

function Part({ label, items, stops = false }: { label: string; items: readonly string[]; stops?: boolean }) {
  if (items.length === 1) {
    return (
      <p className={stops ? "growth-ins-p growth-journey-stops" : "growth-ins-p"}>
        <strong>{label}:</strong> {curly(items[0]!)}
      </p>
    );
  }
  return (
    <div className="growth-stack-tight">
      <strong className="growth-ins-p">{label}</strong>
      <ul className={stops ? "growth-ins-list growth-journey-stops" : "growth-ins-list"}>
        {items.map((i) => (
          <li key={i}>{curly(i)}</li>
        ))}
      </ul>
    </div>
  );
}
