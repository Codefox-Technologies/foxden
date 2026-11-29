import { stackShape } from "@codefox/shared/charts/geometry";

/**
 * The prospect score as a length, with the five things that made it.
 *
 * Ranking three dozen prospects by reading two-digit numbers down a column is
 * the work a bar does for free, and the breakdown was already on the row — the
 * scorer stores each component and the total is their sum, so the segments add
 * up to exactly the filled part rather than to a proportion of something else.
 *
 * It is not `StackBar`: that one always draws its legend, which is right for a
 * panel and five lines too many inside a table cell. The numbers survive in the
 * tooltip and in the screen-reader text instead.
 */
// The five parts are five kinds of thing, so the categorical set's first five
// slots in order (validated as adjacent pairs), not the warning, win and loss marks.
const RAMP = ["var(--viz-cat-1)", "var(--viz-cat-2)", "var(--viz-cat-3)", "var(--viz-cat-4)", "var(--viz-cat-5)"];

interface ScorePart {
  label: string;
  value: number;
}

export function ScoreMeter({
  parts,
  total,
  max = 100,
}: {
  parts: ScorePart[];
  total: number;
  max?: number;
}) {
  const segments = stackShape(parts.map((p) => p.value));
  const filled = Math.min(1, Math.max(0, max > 0 ? total / max : 0));
  const caption = parts.map((p) => `${p.label} ${p.value}`).join(" · ");

  // Spans throughout, not divs: this renders inside a table cell AND inside
  // the anchor a record card is, where a block element is invalid nesting.
  return (
    <span className="mt-1 block w-full min-w-14">
      <span
        className="block h-[3px] w-full overflow-hidden rounded-full bg-muted"
        title={caption}
        aria-hidden
      >
        <span className="flex h-full" style={{ width: `${filled * 100}%` }}>
          {parts.map((part, i) => {
            const fraction = segments[i]?.fraction ?? 0;
            if (fraction <= 0) return null;
            return (
              <span
                key={part.label}
                className="h-full"
                style={{ width: `${fraction * 100}%`, background: RAMP[i % RAMP.length] }}
              />
            );
          })}
        </span>
      </span>
      <span className="sr-only">{caption}</span>
    </span>
  );
}
