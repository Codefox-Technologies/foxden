import type { ComponentProps, CSSProperties, ReactNode } from "react";
import { cx } from "./cx";
import { Icon } from "./icons";

/**
 * Use it once on a screen, for its headline result. The sentence is the point: write what a person would say, then
 * let the dots and figures back it up. Server-renderable.
 */
export interface StoryCardProps extends Omit<ComponentProps<"article">, "children"> {
  /** What the story is about, above the sentence ("The November newsletter, sent 26 Nov"). */
  kicker?: ReactNode;
  /** The one sentence that says what happened ("One in three opened it, and the winter checks took most of the clicks."). */
  headline: ReactNode;
  /** The people reached, as three counts: clicked, opened without a click, and not opened yet. Leave out to draw no dots. */
  people?: { clicked: number; opened: number; notYet: number };
  /** The words of the dot key, in that order; defaults to Clicked, Opened and Not yet. */
  keyLabels?: { clicked: string; opened: string; notYet: string };
  /** What a screen reader hears for the dots; defaults to a sentence built from the counts. */
  peopleLabel?: string;
  /** The most dots drawn; past it, each dot stands for several people and the key says how many. Defaults to 300. */
  maxDots?: number;
  /** The other figures, as chips of a bold value and its words ("3 people clicked"). */
  chips?: readonly { value: ReactNode; label: ReactNode }[];
  /** The big figures along the bottom, read left to right with a chevron between ("59 sent", "53 delivered"). */
  steps?: readonly { value: ReactNode; label: ReactNode }[];
  /** The heading level of the sentence; defaults to 2. */
  headingLevel?: 2 | 3;
}

type Kind = "clicked" | "opened" | "notYet";

/** The species' deep card with a sentence, a field of dots for the people reached, figure chips and the way down. */
export function StoryCard({ kicker, headline, people, keyLabels, peopleLabel, maxDots = 300, chips, steps, headingLevel = 2, className, ...props }: StoryCardProps) {
  const Heading = headingLevel === 3 ? "h3" : "h2";
  const words = { clicked: "Clicked", opened: "Opened", notYet: "Not yet", ...keyLabels };
  const total = people ? people.clicked + people.opened + people.notYet : 0;
  const per = Math.max(1, Math.ceil(total / Math.max(1, maxDots)));
  const dots: Kind[] = people
    ? [
        ...Array<Kind>(Math.ceil(people.clicked / per)).fill("clicked"),
        ...Array<Kind>(Math.ceil(people.opened / per)).fill("opened"),
        ...Array<Kind>(Math.ceil(people.notYet / per)).fill("notYet"),
      ]
    : [];
  const said = peopleLabel ?? (people ? `${total} people reached: ${people.clicked} clicked, ${people.opened} opened, ${people.notYet} have not opened` : "");
  return (
    <article {...props} className={cx("fx-story", className)}>
      {kicker != null && <p className="fx-story-kicker">{kicker}</p>}
      <Heading className="fx-story-headline">{headline}</Heading>
      {people && total > 0 && (
        <>
          <div className="fx-story-dots" role="img" aria-label={said}>
            {dots.map((kind, i) => <i key={i} className="fx-story-dot" data-kind={kind} style={{ "--fx-story-i": i } as CSSProperties} />)}
          </div>
          <p className="fx-story-key">
            {(["clicked", "opened", "notYet"] as const).filter((kind) => people[kind] > 0).map((kind) => (
              <span key={kind}><i className="fx-story-dot" data-kind={kind} aria-hidden="true" />{words[kind]}, {people[kind]}</span>
            ))}
            {per > 1 && <span>Each dot is {per} people</span>}
          </p>
        </>
      )}
      {chips && chips.length > 0 && (
        <ul className="fx-story-chips">
          {chips.map((chip, i) => <li key={i} className="fx-story-chip"><b>{chip.value}</b> {chip.label}</li>)}
        </ul>
      )}
      {steps && steps.length > 0 && (
        <ol className="fx-story-steps">
          {steps.map((step, i) => (
            <li key={i} className="fx-story-step">
              {i > 0 && <span className="fx-story-step-arrow" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>}
              <span className="fx-story-step-figure"><b>{step.value}</b><span>{step.label}</span></span>
            </li>
          ))}
        </ol>
      )}
    </article>
  );
}
