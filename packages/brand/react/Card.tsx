import type { ComponentProps, ReactNode } from 'react';
import { cx } from './cx';

/** Opt-in card parts over kit/lists.css. The legacy Card is still unpadded.
 * Body owns reading space; a List may sit directly between header and footer. */
export interface CardHeaderProps extends Omit<ComponentProps<'header'>, 'title'> {
  /** Heading displayed above the content. */
  title?: ReactNode;
  /** Supporting text beneath the card title. */
  subtitle?: ReactNode;
  /** Count displayed beside the title. */
  count?: ReactNode;
  /** Secondary content between the heading and actions. */
  aside?: ReactNode;
  /** Action controls displayed at the trailing edge. */
  actions?: ReactNode;
  /** Uses the product panel for a header that identifies a product or workspace. */
  tone?: 'plain' | 'panel';
  /** Adds a dividing rule below the header. */
  ruled?: boolean;
  /** A mark before the title, for a panel whose kind is worth showing (a
   *  version history, a knowledge source). Decorative: the title is the name,
   *  so this is hidden from the accessibility tree. */
  glyph?: ReactNode;
  /** The head's own figure, for a chart or a measure whose headline number
   *  belongs beside its name rather than in the plot ("3.9 average", "73
   *  answers"). Canon 9 sets a chart head's figure at Sora 600 22px, which is
   *  what `.fx-card-heading-figure` draws; pass the words with it, as the
   *  counted figure asks (canon 4.5). */
  figure?: ReactNode;
  /** The title's heading level; defaults to h2. A card under a section's own h2 (a chart card in a summary's page
   *  section) takes h3, so the outline reads section, then card. */
  as?: 'h2' | 'h3' | 'h4';
}
/** Groups a card title, metadata and actions, with an optional dividing rule. */
export function CardHeader({ title, subtitle, count, aside, actions, ruled, tone = 'plain', glyph, figure, as: Heading = 'h2', className, children, ...props }: CardHeaderProps) {
  return <header {...props} className={cx('fx-card-header', className)} data-ruled={ruled || undefined} data-tone={tone === 'panel' ? tone : undefined}>
    <div className="fx-card-heading"><div className="fx-card-heading-line">{glyph != null && <span className="fx-card-heading-glyph" aria-hidden="true">{glyph}</span>}{title != null && <Heading className="fx-card-heading-title">{title}</Heading>}{count != null && <span className="fx-count fx-card-count">{count}</span>}{figure != null && <span className="fx-card-heading-figure">{figure}</span>}</div>
      {subtitle != null && <p className="fx-card-heading-sub">{subtitle}</p>}{children}</div>
    {aside != null && <span className="fx-card-aside">{aside}</span>}
    {actions != null && <div className="fx-card-actions">{actions}</div>}
  </header>;
}
export interface CardBodyProps extends ComponentProps<'div'> {
  /** Body spacing register; defaults to "default". */
  size?: 'default' | 'sm';
  /** Wraps children in the constrained reading column. */
  reading?: boolean;
}
/** Adds card body spacing and an optional constrained reading column. */
export function CardBody({ size = 'default', reading, className, children, ...props }: CardBodyProps) {
  return <div {...props} className={cx('fx-card-body', className)} data-size={size}>
    {reading ? <div className="fx-card-reading">{children}</div> : children}
  </div>;
}
export interface CardFooterProps extends ComponentProps<'footer'> {
  /** Action controls displayed at the trailing edge. */
  actions?: ReactNode;
}
/** Places supporting content and trailing actions at the foot of a card. */
export function CardFooter({ actions, className, children, ...props }: CardFooterProps) {
  return <footer {...props} className={cx('fx-card-footer', className)}>{children}{actions != null && <div className="fx-card-actions">{actions}</div>}</footer>;
}
/** Draws a separator between sections of a card. */
export function CardSep({ className, ...props }: ComponentProps<'hr'>) {
  return <hr {...props} className={cx('fx-card-sep', className)} />;
}
/** Labels a subsection within a card using the shared heading treatment. */
export function SubHead({ className, ...props }: ComponentProps<'h3'>) {
  return <h3 {...props} className={cx('fx-card-subhead', className)} />;
}
