/** The acceptance ledger: what a screen could not draw from the library as it stands, kept as data so
 * `scripts/acceptance-gaps.test.mjs` can hold every note to the library's real exports and icon set. */
import type { ReactNode } from 'react';
import { Alert } from '@brand/react/Notice';

/** One true library gap: the part (an exported component, or a part the library does not have yet) and the
 * sentence that finishes it, ending with the lab selector it would replace. */
export type Gap = readonly [part: string, lacks: string];

const series = (items: readonly string[]) => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/** A screen's true library gaps. `glyphs` names lab glyphs the icon set lacks (their nearest glyphs stand in);
 * `fixture` explains a difference that comes from the supplied data, not from the library. */
export function LibraryGaps({ title = 'Library gaps', gaps = [], glyphs = [], fixture }: { title?: string; gaps?: readonly Gap[]; glyphs?: readonly string[]; fixture?: ReactNode }) {
  // A screen with nothing left to report says nothing, rather than drawing an empty notice.
  if (gaps.length === 0 && glyphs.length === 0 && fixture == null) return null;
  return <Alert tone="plain" size="sm" live="off" title={title} data-acceptance-gaps="">
    {gaps.map(([part, lacks]) => <span key={`${part} ${lacks}`} data-gap-part={part}>{part} {lacks} </span>)}
    {glyphs.length > 0 && <span data-gap-glyphs={glyphs.join(' ')}>Glyphs the icon set lacks: {series(glyphs)}. </span>}
    {fixture != null && <span data-gap-fixture="">{fixture}</span>}
  </Alert>;
}
