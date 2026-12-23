import type { ComponentProps } from 'react';
import { cx } from './cx';
import { cutWords, SEARCH_CUT, searchTrail } from './search-preview-state';

interface SearchPreviewProps extends Omit<ComponentProps<'figure'>, 'children' | 'title'> {
  /** The site's name, as a search engine names the site above its result. */
  siteName: string;
  /** The page's whole address: drawn as its host and path, the trail a search result shows. */
  url: string;
  /** The page's title: cut at about 60 characters, as a result cuts it. */
  title: string;
  /** Its description: cut at about 160 characters; empty draws none, as a search engine then picks words itself. */
  description?: string;
}

/**
 * How a page shows in a search engine's results: the site's mark and name, its address as a trail, the title and the
 * description, each cut about where a result cuts it, so a person sees what a searcher will before it goes live. For a
 * page's or a post's search settings and its record. Draws only: no state, server-renderable, light and dark from the
 * chassis' roles. The mark is the name's first letter, decorative.
 */
export function SearchPreview({ siteName, url, title, description, className, ...props }: SearchPreviewProps) {
  const trail = searchTrail(url);
  const name = siteName.trim() || trail.host;
  const line = description ? cutWords(description, SEARCH_CUT.description) : '';
  return <figure {...props} className={cx('fx-search-preview', className)}>
    <span className="fx-search-preview-site">
      <span className="fx-search-preview-mark" aria-hidden="true">{name.charAt(0).toUpperCase()}</span>
      <span className="fx-search-preview-where">
        <span className="fx-search-preview-name">{name}</span>
        <span className="fx-search-preview-trail">{[trail.host, ...trail.path].join(' › ')}</span>
      </span>
    </span>
    <span className="fx-search-preview-title">{cutWords(title, SEARCH_CUT.title)}</span>
    {line ? <span className="fx-search-preview-line">{line}</span> : null}
  </figure>;
}
