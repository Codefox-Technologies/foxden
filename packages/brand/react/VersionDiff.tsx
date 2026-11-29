import { Fragment, type ComponentProps, type ReactNode } from 'react';
import { cx } from './cx';
import { HOUSE_LOCALE } from './locale-defaults';
import { VERSIONS_MESSAGES, type VersionsMessages } from './messages/versions';
import { diffSummary, diffText, foldedRuns, sideOf, type DiffBlock, type DiffPart } from './text-diff';

/** Two versions of a page or a document, compared word by word.
 *
 * The marks are typographic and carry no hue. Added text is ink, underlined,
 * on the neutral mark ground; removed text is muted and struck through. A
 * change between versions is not a status (canon 6: green and red say what
 * state a thing is in, and red asks for action now), and the accent means the
 * selection, so neither is spent here. Underline and strike, a sign in the
 * margin and words for a screen reader ("Added: … end of addition") tell the
 * two apart without colour; the legend shows the same marks. */
export interface VersionDiffProps extends Omit<ComponentProps<'section'>, 'children'> {
  /** The earlier version's text, paragraphs separated by blank lines. */
  before: string;
  /** The later version's text. */
  after: string;
  /** Name of the earlier version, such as Version 4; defaults to Before. */
  beforeLabel?: string;
  /** Name of the later version, such as Version 5; defaults to After. */
  afterLabel?: string;
  /** One column with the changes marked in place (the default), or the two versions side by side; side by side stacks in a narrow frame. */
  view?: 'inline' | 'split';
  /** `ignore` (the default) does not mark a change of spacing; `exact` marks every character. */
  whitespace?: 'ignore' | 'exact';
  /** Unchanged paragraphs kept on each side of a change before the rest fold behind a disclosure; defaults to 2. */
  context?: number;
  /** Draws the counts and the legend above the comparison; defaults to true. */
  summary?: boolean;
  /** The locale its counts are written in. It renders on the server, so it takes the locale as a prop rather than from LocaleProvider; defaults to the house locale, en-GB. */
  locale?: string;
  /** The comparison's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<VersionsMessages>;
}

const SIGN: Record<DiffBlock['kind'], string> = { equal: '', insert: '+', delete: '−', change: '±' };

function Mark({ part, block, m }: { part: DiffPart; block?: boolean; m: VersionsMessages }) {
  if (part.kind === 'equal') return <>{part.text}</>;
  const added = part.kind === 'insert';
  const Tag = added ? 'ins' : 'del';
  // A space at either edge stays in the text but outside the mark, so an underline or a strike covers words
  // only; a change that is only spacing (whitespace exact) keeps its spaces inside, or nothing would show.
  const [, lead, words, trail] = /\S/.test(part.text) ? /^(\s*)([\s\S]*?)(\s*)$/.exec(part.text)! : ['', '', part.text, ''];
  return <>{lead}<Tag className={added ? 'fx-diff-ins' : 'fx-diff-del'}>
    <span className="fx-diff-sr">{added ? (block ? m.addedParagraph : m.addedWords) : (block ? m.removedParagraph : m.removedWords)}</span>
    {words}
    <span className="fx-diff-sr">{added ? m.endOfAddition : m.endOfRemoval}</span>
  </Tag>{trail}</>;
}

function Text({ parts, kind, m }: { parts: readonly DiffPart[]; kind: DiffBlock['kind']; m: VersionsMessages }) {
  return <p className="fx-diff-text">{parts.map((part, i) => <Mark key={i} part={part} block={kind === 'insert' || kind === 'delete'} m={m} />)}</p>;
}

/** Unchanged runs fold behind a native disclosure: readable without script, and opened by find in page. */
function withFolds(diff: readonly DiffBlock[], context: number, locale: string, m: VersionsMessages, draw: (block: DiffBlock, index: number) => ReactNode): ReactNode[] {
  const folds = Number.isFinite(context) ? foldedRuns(diff, Math.max(0, Math.floor(context))) : [];
  const out: ReactNode[] = [];
  let i = 0;
  for (const [from, to] of folds) {
    for (; i < from; i++) out.push(draw(diff[i]!, i));
    out.push(<details key={`fold-${from}`} className="fx-diff-fold"><summary>{m.unchangedParagraphs(to - from, (to - from).toLocaleString(locale))}</summary>{diff.slice(from, to).map((block, k) => draw(block, from + k))}</details>);
    i = to;
  }
  for (; i < diff.length; i++) out.push(draw(diff[i]!, i));
  return out;
}

/** Shows what changed between two versions, inline or side by side, with unchanged stretches folded. Server-renderable. */
export function VersionDiff({ before, after, beforeLabel: givenBefore, afterLabel: givenAfter, view = 'inline', whitespace = 'ignore', context = 2, summary = true, locale = HOUSE_LOCALE, words: given, className, ...props }: VersionDiffProps) {
  const m = { ...VERSIONS_MESSAGES, ...given };
  const beforeLabel = givenBefore ?? m.before, afterLabel = givenAfter ?? m.after;
  const diff = diffText(before, after, { whitespace });
  const counts = diffSummary(diff);
  const name = m.changesFrom(beforeLabel, afterLabel);
  const counted = (count: number) => ({ count, text: count.toLocaleString(locale) });
  const words = counts.changedBlocks
    ? m.changes({ added: counted(counts.inserted), removed: counted(counts.deleted), paragraphs: counted(counts.changedBlocks) })
    : m.noChanges;
  const inline = (block: DiffBlock, index: number) => <div key={index} className="fx-diff-block" data-kind={block.kind}>
    <span className="fx-diff-sign" aria-hidden="true">{SIGN[block.kind]}</span>
    <Text parts={block.parts} kind={block.kind} m={m} />
  </div>;
  const split = (block: DiffBlock, index: number) => <div key={index} className="fx-diff-row" data-kind={block.kind}>
    {(['before', 'after'] as const).map(side => {
      const parts = sideOf(block.parts, side);
      const empty = !parts.length;
      // An unchanged paragraph is said once, on the later side.
      return <div key={side} className="fx-diff-cell" data-side={side} data-empty={empty || undefined} aria-hidden={(empty || (block.kind === 'equal' && side === 'before')) || undefined}>
        <span className="fx-diff-cell-side">{side === 'before' ? beforeLabel : afterLabel}</span>
        {!empty && <Text parts={parts} kind={block.kind} m={m} />}
      </div>;
    })}
  </div>;
  return <section {...props} className={cx('fx-diff', className)} aria-label={props['aria-label'] ?? name} data-view={view}>
    {summary && <header className="fx-diff-head">
      <p className="fx-diff-summary">{words}</p>
      <p className="fx-diff-legend" aria-hidden="true"><ins className="fx-diff-ins">{m.added}</ins><del className="fx-diff-del">{m.removed}</del></p>
    </header>}
    {!diff.length ? <p className="fx-diff-empty">{m.bothEmpty}</p> : view === 'split'
      ? <div className="fx-diff-split">
        <div className="fx-diff-row fx-diff-columns" aria-hidden="true"><div className="fx-diff-cell">{beforeLabel}</div><div className="fx-diff-cell">{afterLabel}</div></div>
        {withFolds(diff, context, locale, m, split)}
      </div>
      : <div className="fx-diff-inline">{withFolds(diff, context, locale, m, inline).map((node, i) => <Fragment key={i}>{node}</Fragment>)}</div>}
  </section>;
}
