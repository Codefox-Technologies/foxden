import type { ComponentProps } from 'react';
import { cx } from './cx';
import { CopyButton } from './copy';
import { codeSpans } from './code-text';
import { COPY_MESSAGES, type CopyMessages } from './messages/copy';

/** Exact source, with no inferred syntax colours. CopyButton owns useCopy,
 * including its HTTP fallback and live copied or failed announcement.
 * .fx-code is the same mono register for ids and keys inside prose.
 */
export interface CodeBlockProps extends Omit<ComponentProps<'figure'>, 'children'> {
  /** Exact source text displayed and copied. */
  code: string;
  /** Optional language name displayed in the header; does not enable highlighting. */
  language?: string;
  /** Snippet title and accessible source label; defaults to "Code". */
  label?: string;
  /** Shows the copy action; defaults to true. */
  copy?: boolean;
  /** Wraps long source lines instead of preserving one horizontal line; defaults to false. */
  wrap?: boolean;
  /** This family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. The copy button reads the provider itself unless `copy` is named here. */
  words?: Partial<CopyMessages>;
}
/** Displays exact source text in a scrollable code region with an optional copy action. */
export function CodeBlock({ code, language, label: suppliedLabel, copy = true, wrap = false, words, className, ...props }: CodeBlockProps) {
  const m = { ...COPY_MESSAGES, ...words };
  const label = suppliedLabel ?? m.code;
  return <figure {...props} className={cx('fx-code-block', className)} data-wrap={wrap || undefined}>
    <figcaption className="fx-code-head"><span className="fx-file-label">{label}</span>{language && <span className="fx-file-meta">{language}</span>}{copy && <CopyButton value={code} label={words?.copy} />}</figcaption>
    <pre className="fx-code-source" tabIndex={0} role="region" aria-label={m.source(label)}><code>{code}</code></pre>
  </figure>;
}

export interface CodeTextProps extends Omit<ComponentProps<'span'>, 'children'> {
  /** The sentence, with each command, key or id between backticks: "Run `foxden email set`". An unpaired backtick stays text. */
  text: string;
}
/** Draws a sentence whose backticked parts are commands, keys or ids in the mono register (.fx-code), inline in the prose around it. */
export function CodeText({ text, className, ...props }: CodeTextProps) {
  return <span {...props} className={className}>
    {codeSpans(text).map((span, i) => span.code ? <code key={i} className="fx-code">{span.text}</code> : span.text)}
  </span>;
}
