import type { ComponentProps, CSSProperties, ReactNode } from 'react';
import { cx } from './cx';
import { inertDocument } from './preview-state';

export type PreviewDevice = 'desktop' | 'phone';
export type PreviewScheme = 'light' | 'dark';

interface PreviewFrameProps extends Omit<ComponentProps<'figure'>, 'children' | 'title'> {
  /** The whole document to show, as a reader gets it. It runs in a sandbox: no script, an origin of its own, and no link it holds goes anywhere. */
  html: string;
  /** The frame's accessible name, such as "The email as a reader sees it". */
  title: string;
  /** A desktop window or a phone, 390 pixels wide. */
  device?: PreviewDevice;
  /** The colour scheme the document is asked for: what a reader whose device is dark gets, where the document answers for it. */
  scheme?: PreviewScheme;
  /** A small, still copy for a card: the document laid out at its frame's size divided by this, then scaled down to fit, not focusable. */
  scale?: number;
  /** The window's height in pixels (desktop and thumbnail); the phone keeps a phone's. Defaults to filling its frame. */
  height?: number;
  /** A line above the window, such as the subject or the device. */
  caption?: ReactNode;
  /** On a desktop, the page's address in a browser's bar across the window's top (a page, not an email); omit it for none. */
  address?: ReactNode;
  /** A thumbnail loads at once rather than when it nears the screen (a frozen copy the page is about); defaults to false. */
  eager?: boolean;
}

/**
 * A document seen as its reader sees it (an email, a page): the product's own rendered HTML in a sandboxed frame,
 * never an imitation of it. On a desktop it fills a window; on a phone it is 390 pixels wide in a phone's outline;
 * either can be asked for the dark scheme, which reaches the document's own `prefers-color-scheme`. Scaled, it is a
 * card's small preview. Server-renderable: no state, no effect.
 */
export function PreviewFrame({ html, title, device = 'desktop', scheme = 'light', scale, height, caption, address, eager = false, className, style, ...props }: PreviewFrameProps) {
  const thumbnail = scale !== undefined;
  const frameStyle: CSSProperties = { colorScheme: scheme };
  if (!thumbnail && device === 'desktop' && height) frameStyle.height = height;
  return <figure {...props} className={cx('fx-preview', className)} data-device={thumbnail ? 'thumbnail' : device} data-scheme={scheme}
    style={thumbnail ? { ...style, height, ['--fx-preview-scale' as string]: scale } : style}>
    {caption != null && !thumbnail && <figcaption className="fx-preview-caption">{caption}</figcaption>}
    <div className="fx-preview-window">
      {address != null && !thumbnail && device === 'desktop' && <BrowserBar address={address} />}
      <iframe className="fx-preview-document" title={title} srcDoc={inertDocument(html, { overlayScrollbars: !thumbnail && device === 'phone' })} sandbox="" referrerPolicy="no-referrer" loading={thumbnail && !eager ? 'lazy' : undefined}
        tabIndex={thumbnail ? -1 : undefined} aria-hidden={thumbnail || undefined} style={frameStyle} />
    </div>
  </figure>;
}

/** A browser's bar: three dots and, when given, the page's address in its field. Drawn, so it is hidden from a screen reader. */
function BrowserBar({ address }: { address?: ReactNode }) {
  return <div className="fx-browser-bar" aria-hidden="true">
    <span className="fx-browser-dots"><i /><i /><i /></span>
    {address != null && <span className="fx-browser-address">{address}</span>}
  </div>;
}

interface BrowserWindowProps extends ComponentProps<'div'> {
  /** The page's address, shown in the bar's field (drawn: the page's own heading names it to a screen reader). */
  address?: ReactNode;
}

/**
 * A page as it sits in a browser's window: a bar with three dots and its address across the top, then the page, on a
 * card with the window's shadow. For a page builder's canvas, where the page is edited in place and not a frame's
 * document; a page seen read only is a PreviewFrame with `address`, which draws the same bar.
 */
export function BrowserWindow({ address, className, children, ...props }: BrowserWindowProps) {
  return <div {...props} className={cx('fx-browser', className)}>
    <BrowserBar address={address} />
    <div className="fx-browser-page">{children}</div>
  </div>;
}
