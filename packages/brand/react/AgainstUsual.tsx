import type { ComponentProps, CSSProperties, ReactNode } from "react";
import { cx } from "./cx";

/** Say the comparison in the note, in plain words: `tone` only repeats what the words say. Server-renderable. */
export interface AgainstUsualRow {
  /** The figure's name ("Opened"). */
  label: ReactNode;
  /** The comparison in words, under the name ("Lower than your usual 55%"). */
  note?: ReactNode;
  /** Whether this time is worse or better than usual, which colours the note; neutral by default. */
  tone?: "worse" | "better" | "neutral";
  /** This time's value, on the bar's scale. */
  value: number;
  /** The usual value, on the same scale, marked on the bar. */
  usual: number;
  /** The top of the bar's scale (100 for a percentage). */
  max: number;
  /** This time's value as it is written at the row's end ("32%", "3 people"). */
  valueLabel: ReactNode;
  /** The usual as words, for the bar's spoken name ("55%"); the bar says only the value without it. */
  usualLabel?: string;
}

export interface AgainstUsualProps extends Omit<ComponentProps<"section">, "children" | "title"> {
  /** The heading over the rows ("Against your usual"); leave out where the page already says it. */
  title?: ReactNode;
  /** A quiet line beside the heading that says what usual means ("Your last four sends"). */
  aside?: ReactNode;
  /** The figures, one row each. */
  rows: readonly AgainstUsualRow[];
  /** A closing line under the rows, with its own icon if any. */
  foot?: ReactNode;
  /** The word over the usual mark; defaults to "usual". */
  usualWord?: string;
  /** No card frame, for rows set inside a card the page already draws. */
  bare?: boolean;
  /** The heading level of the title; defaults to 2. */
  headingLevel?: 2 | 3;
}

const share = (n: number, max: number) => `${Math.min(100, Math.max(0, (n / Math.max(max, Number.EPSILON)) * 100))}%`;

/** Figures of this time beside the usual: a word note, a bar with the usual marked, and the value. */
export function AgainstUsual({ title, aside, rows, foot, usualWord = "usual", bare, headingLevel = 2, className, ...props }: AgainstUsualProps) {
  const Heading = headingLevel === 3 ? "h3" : "h2";
  return (
    <section {...props} className={cx("fx-usual", className)} data-bare={bare || undefined}>
      {(title != null || aside != null) && (
        <header className="fx-usual-head">
          {title != null && <Heading className="fx-usual-title">{title}</Heading>}
          {aside != null && <p className="fx-usual-aside">{aside}</p>}
        </header>
      )}
      {rows.map((row, i) => {
        const valueText = typeof row.valueLabel === "string" ? row.valueLabel : String(row.value);
        const spoken = row.usualLabel ? `${valueText} this time, ${row.usualLabel} usually` : `${valueText} this time`;
        return (
          <div key={i} className="fx-usual-row">
            <div className="fx-usual-name">
              <b>{row.label}</b>
              {row.note != null && <span className="fx-usual-note" data-tone={row.tone && row.tone !== "neutral" ? row.tone : undefined}>{row.note}</span>}
            </div>
            <span className="fx-usual-bar" role="img" aria-label={spoken} title={spoken}>
              <i className="fx-usual-fill" style={{ inlineSize: share(row.value, row.max) } as CSSProperties} />
              <em className="fx-usual-mark" style={{ insetInlineStart: share(row.usual, row.max) } as CSSProperties}><span>{usualWord}</span></em>
            </span>
            <b className="fx-usual-value">{row.valueLabel}</b>
          </div>
        );
      })}
      {foot != null && <p className="fx-usual-foot">{foot}</p>}
    </section>
  );
}
