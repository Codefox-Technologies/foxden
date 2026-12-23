import type { ComponentProps } from 'react';
import { cx } from './cx';

interface LinkPreviewProps extends Omit<ComponentProps<'figure'>, 'children' | 'title'> {
  /** The page's title, as a site that unfurls the link shows it. */
  title: string;
  /** Its one line under the title; empty draws none. */
  description?: string;
  /** The picture it unfurls with, its address; none draws the card without one. */
  image?: string | null;
  /** The host it is on, such as `larkmoor-supply.example`: always shown, so the reader knows where it leads. */
  host: string;
}

/**
 * How a link unfurls where it is shared (a chat, a social post, a search result): its picture, title, line and host,
 * as one card. For a product's sharing settings and a post's composer, to show the link before it goes. Draws only:
 * no state, no fetching, server-renderable; the product says what the page's card holds. The picture is decorative
 * (the title says what it is about).
 */
export function LinkPreview({ title, description, image, host, className, ...props }: LinkPreviewProps) {
  return <figure {...props} className={cx('fx-link-preview', className)}>
    {image ? <span className="fx-link-preview-image"><img src={image} alt="" loading="lazy" /></span> : null}
    <figcaption className="fx-link-preview-body">
      <span className="fx-link-preview-host">{host}</span>
      <span className="fx-link-preview-title">{title}</span>
      {description ? <span className="fx-link-preview-line">{description}</span> : null}
    </figcaption>
  </figure>;
}
