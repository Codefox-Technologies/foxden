import type { ComponentProps, ReactNode } from 'react';
import { AnchorNav, type AnchorItem } from './Navigation';
import { cx } from './cx';

/** Styles semantic HTML and markdown output for reading, preserving nested kit components. */
export function Prose({ className, ...props }: ComponentProps<'div'>) {
  return <div {...props} className={cx('fx-prose', className)} />;
}
export interface ReadingColumnProps extends ComponentProps<'div'> {
  /** Optional section links; move above the prose when the frame is narrower than 860px. */
  contents?: readonly AnchorItem[];
  /** Optional supporting content beside the prose, below any contents links. */
  aside?: ReactNode;
}
/** Constrains reading to 68ch with an optional responsive contents and aside column. */
export function ReadingColumn({ contents, aside, children, className, ...props }: ReadingColumnProps) {
  return <div className="fx-reading-frame"><div {...props} className={cx('fx-reading', className)} data-aside={!!(contents?.length || aside) || undefined}>
    {(!!contents?.length || aside != null) && <aside className="fx-reading-aside">{contents?.length ? <AnchorNav items={contents} /> : null}{aside}</aside>}
    <div className="fx-reading-body">{children}</div>
  </div></div>;
}
