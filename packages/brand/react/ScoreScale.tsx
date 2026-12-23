import { useId, type ComponentProps, type CSSProperties, type ReactNode } from 'react';
import { cx } from './cx';

interface ScoreScaleProps extends Omit<ComponentProps<'fieldset'>, 'children' | 'defaultValue' | 'onChange'> {
  /** What the form sends the chosen number as. */
  name: string;
  /** The scale's name, its fieldset legend ("Your score"). */
  legend: ReactNode;
  /** Keep the legend for screen readers only, where the page's heading already asks the question. */
  legendHidden?: boolean;
  /** The lowest number: 0 for "how likely are you to recommend us", 1 for a rating. */
  min: number;
  /** The highest number, 2 to 11 choices in all with the lowest (10, 5). */
  max: number;
  /** The number chosen when the page opens, or none. */
  defaultValue?: number | null;
  /**
   * A number drawn as the reader's choice without being chosen: the one they pressed in an email. The form carries no
   * number until they choose one, or confirm this one with a submit button of their own; choosing another clears it.
   */
  marked?: number | null;
  /** The words under the first number ("Not at all likely"). */
  lowLabel?: string;
  /** The words under the last number ("Extremely likely"). */
  highLabel?: string;
  /** One sentence that says what the ends mean, read with every choice ("0 means not at all likely; 10 means extremely likely"). */
  hint?: ReactNode;
  /** A number must be chosen before the form goes. */
  required?: boolean;
  /** Every choice off (a preview). */
  disabled?: boolean;
}

/**
 * A scale of numbered choices drawn as one row of equal tiles: 0 to 10 for "how likely are you to recommend us", 1 to 5
 * for a rating. Native radios underneath (one tab stop; the arrows move and choose; `name` posts with a plain form, no
 * script needed), the tile wearing the choice. More than six choices fold into two even rows on a phone, so eleven never
 * wrap mid-scale; the end words sit under the first and the last tile. Server-renderable.
 */
export function ScoreScale({ name, legend, legendHidden = false, min, max, defaultValue = null, marked = null, lowLabel, highLabel, hint, required, disabled, className, style, ...props }: ScoreScaleProps) {
  const id = useId();
  const numbers = Array.from({ length: Math.max(0, max - min + 1) }, (_, i) => min + i);
  const hintId = hint != null ? `${id}-hint` : undefined;
  const vars = { ...style, '--fx-score-count': numbers.length, '--fx-score-half': Math.ceil(numbers.length / 2) } as CSSProperties;
  return <fieldset {...props} className={cx('fx-score-scale', className)} aria-describedby={hintId} disabled={disabled}>
    <legend className="fx-score-scale-legend" data-hidden={legendHidden || undefined}>{legend}</legend>
    <div className="fx-score-scale-row" data-many={numbers.length > 6 || undefined} style={vars}>
      {numbers.map((n) => <label key={n} className="fx-score-tile" data-marked={marked === n || undefined}>
        <input className="fx-score-input" type="radio" name={name} value={String(n)} defaultChecked={defaultValue === n} required={required} />
        <span className="fx-score-number">{n}</span>
      </label>)}
    </div>
    {/* Hidden from a screen reader only when the hint says the same words; without a hint they are read. */}
    {lowLabel || highLabel ? <div className="fx-score-scale-ends" aria-hidden={hint != null || undefined}><span>{lowLabel}</span><span>{highLabel}</span></div> : null}
    {/* With the end words drawn, the hint is for a screen reader alone (it says what the hidden ends say). */}
    {hint != null ? <p id={hintId} className="fx-score-scale-hint" data-hidden={lowLabel || highLabel ? true : undefined}>{hint}</p> : null}
  </fieldset>;
}
