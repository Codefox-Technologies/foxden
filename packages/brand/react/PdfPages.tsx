"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { cx } from './cx';
import { Icon } from './icons';
import { isTypingTarget } from './keys';
import { readingDirection, useLocale } from './locale';
import { fitPage, clampZoom, zoomStep, pageLayouts, visiblePages, pageAt, pageFromKey, stripFromKey, cropPlacement, type PdfPageSize, type PdfRegion, type PdfViewport } from './pdf-layout';

/** Products load pdfjs and own its document lifecycle. Supply scale-1 page
 * sizes, as the existing viewers do, so overlays and scroll targets are exact
 * before painting. loadPage is zero-based; page and callbacks are one-based.
 * render receives a private canvas and a device-pixel scale. It may return a
 * cancellable task or a promise. Superseded paints never touch a live canvas. */
export interface PdfDocument { id: string; pages: readonly PdfPageSize[] }
export interface PdfRenderTask { promise: Promise<void>; cancel: () => void }
export interface PdfPage extends PdfPageSize {
  render: (canvas: HTMLCanvasElement, scale: number) => void | Promise<void> | PdfRenderTask;
}
export type PdfPageLoader = (index: number) => PdfPage | Promise<PdfPage>;
export interface PdfPagesProps extends Omit<ComponentProps<'div'>, 'children'> {
  /** Document identity and scale-1 page sizes; null shows metadata loading. */
  document: PdfDocument | null;
  /** Loads a zero-based page and its renderer; the product owns pdfjs and document cleanup. */
  loadPage: PdfPageLoader;
  /** Accessible document name used by the viewer, page images and loading messages. */
  label: string;
  /** Optional document-load error, taking precedence over the viewer. */
  error?: string;
  /** Retries document loading; omitted hides the document retry button. */
  onRetry?: () => void;
  /** Controlled current page, one-based and clamped to the document. */
  page?: number;
  /** Initial uncontrolled page, one-based; defaults to 1. */
  defaultPage?: number;
  /** Reports the current page as a one-based number. */
  onPageChange?: (page: number) => void;
  /** Controlled scale relative to fit width, clamped to 0.5 through 3. */
  zoom?: number;
  /** Initial uncontrolled scale relative to fit width; defaults to 1. */
  defaultZoom?: number;
  /** Reports the scale relative to fit width. */
  onZoomChange?: (zoom: number) => void;
  /** Shows page thumbnails when the frame is at least 720px wide; defaults to true. */
  thumbnails?: boolean;
  /** Corsac's signing fields remain a product-owned overlay in CSS pixels. */
  overlay?: (page: number, viewport: PdfViewport) => ReactNode;
  /** Reports each one-based page’s layout in CSS pixels after geometry changes. */
  onViewport?: (page: number, viewport: PdfViewport) => void;
  /** Runs once per document after page 1 finishes painting. */
  onFirstPagePainted?: () => void;
  /** Pages with at least a third visible, for a room's reading events. */
  onVisiblePagesChange?: (pages: readonly number[]) => void;
  /** The pages flow in the page's own scroll instead of a framed reader: no
   * toolbar, no thumbnails, no inner scroll region or keyboard paging, each
   * page painted as it nears the screen. For a surface that IS the document,
   * such as a signing ceremony or a builder's canvas; defaults to false. */
  flow?: boolean;
}
const useMeasure = typeof window === 'undefined' ? useEffect : useLayoutEffect;

function PageCanvas({ index, viewport, load, label, onPaint, preview = false }: { index: number; viewport: PdfViewport; load: PdfPageLoader; label: string; onPaint?: () => void; preview?: boolean }) {
  const m = useLocale().messages.pdf;
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const painted = useRef(onPaint);
  painted.current = onPaint;
  useEffect(() => {
    let cancelled = false;
    let task: PdfRenderTask | undefined;
    const target = canvas.current;
    setState('loading');
    (async () => {
      const page = await load(index);
      if (cancelled || !target) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      // Detached canvases prevent late or uncancellable tasks overwriting a
      // newer zoom or document. Only a completed, current paint is published.
      const buffer = window.document.createElement('canvas');
      buffer.width = Math.ceil(viewport.width * dpr);
      buffer.height = Math.ceil(viewport.height * dpr);
      const result = page.render(buffer, viewport.width / page.width * dpr);
      if (result && 'promise' in result) { task = result; await task.promise; }
      else await result;
      if (cancelled) return;
      target.width = buffer.width; target.height = buffer.height;
      const context = target.getContext('2d');
      if (!context) throw new Error('Canvas unavailable');
      context.drawImage(buffer, 0, 0);
      setState('ready'); painted.current?.();
    })().catch(() => { if (!cancelled) setState('error'); });
    return () => { cancelled = true; task?.cancel(); };
  }, [index, viewport.width, viewport.height, load, attempt]);
  return <>
    <canvas ref={canvas} className="fx-pdf-canvas" role="img" aria-label={label} hidden={state !== 'ready'} />
    {state === 'loading' && <span className="fx-pdf-skeleton" role={preview ? undefined : 'status'} aria-label={preview ? undefined : m.loadingPage(label)}><span /><span /><span /><span /></span>}
    {state === 'error' && (preview ? <Icon name="file" /> : <div className="fx-pdf-message" role="alert"><Icon name="alert" /><span>{m.notDisplayed(label)}</span><button type="button" className="fx-btn fx-btn-sm" onClick={() => setAttempt(value => value + 1)}>{m.tryAgain}</button></div>)}
  </>;
}

/** A fit-width PDF viewer with lazy painting, zoom, paging and optional thumbnails, measured before paint. */
export function PdfPages({ document, label, error, onRetry, className, loadPage, page, defaultPage, onPageChange, zoom, defaultZoom, onZoomChange, thumbnails, overlay, onViewport, onFirstPagePainted, onVisiblePagesChange, onKeyDown, flow, ...props }: PdfPagesProps) {
  const m = useLocale().messages.pdf;
  if (flow) return <div {...props} className={cx('fx-pdf-frame', 'fx-pdf-flow', className)}>
    {error ? <div className="fx-pdf-message" role="alert"><Icon name="alert" /><span>{error}</span>{onRetry && <button type="button" className="fx-btn" onClick={onRetry}>{m.tryAgain}</button>}</div>
      : !document ? <div className="fx-pdf-loading" role="status">{m.loadingDocument(label)}<div className="fx-pdf-skeleton"><span /><span /><span /></div></div>
      : !document.pages.length ? <p className="fx-pdf-message">{m.noPages(label)}</p>
      : <FlowViewer key={document.id} document={document} label={label} loadPage={loadPage} overlay={overlay} onViewport={onViewport} onFirstPagePainted={onFirstPagePainted} />}
  </div>;
  return <div {...props} className={cx('fx-pdf-frame', className)}>
    {error ? <div className="fx-pdf-message" role="alert"><Icon name="alert" /><span>{error}</span>{onRetry && <button type="button" className="fx-btn" onClick={onRetry}>{m.tryAgain}</button>}</div>
      : !document ? <div className="fx-pdf-loading" role="status">{m.loadingDocument(label)}<div className="fx-pdf-skeleton"><span /><span /><span /></div></div>
      : !document.pages.length ? <p className="fx-pdf-message">{m.noPages(label)}</p>
      : <Viewer key={document.id} document={document} label={label} loadPage={loadPage} page={page} defaultPage={defaultPage} onPageChange={onPageChange} zoom={zoom} defaultZoom={defaultZoom} onZoomChange={onZoomChange} thumbnails={thumbnails} overlay={overlay} onViewport={onViewport} onFirstPagePainted={onFirstPagePainted} onVisiblePagesChange={onVisiblePagesChange} onKeyDown={onKeyDown} />}
  </div>;
}

function Viewer({ document, loadPage, label, page: controlledPage, defaultPage = 1, onPageChange, zoom: controlledZoom, defaultZoom = 1, onZoomChange, thumbnails = true, overlay, onViewport, onFirstPagePainted, onVisiblePagesChange, onKeyDown, ...props }: Omit<PdfPagesProps, 'document'> & { document: PdfDocument }) {
  const m = useLocale().messages.pdf;
  const viewport = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 600, height: 620, top: 0 });
  const [ownZoom, setOwnZoom] = useState(defaultZoom);
  const [ownPage, setOwnPage] = useState(defaultPage);
  const zoom = clampZoom(controlledZoom ?? ownZoom);
  const count = document.pages.length;
  const boundPage = (value: number) => Math.max(1, Math.min(count, Number.isFinite(value) ? Math.floor(value) : 1));
  const page = boundPage(controlledPage ?? ownPage);
  const layouts = useMemo(() => pageLayouts(document.pages, Math.min(820, Math.max(1, box.width - 32)), zoom), [document.pages, box.width, zoom]);
  const near = new Set(visiblePages(layouts, Math.max(0, box.top - 16), box.height));
  const callbacks = useRef({ onPageChange, onViewport, onFirstPagePainted, onVisiblePagesChange });
  callbacks.current = { onPageChange, onViewport, onFirstPagePainted, onVisiblePagesChange };
  const firstPaint = useRef(false);
  const pending = useRef<number | null>(page);
  const cache = useMemo(() => new Map<number, Promise<PdfPage>>(), [loadPage, document.id]);
  const load = useCallback((index: number) => {
    let request = cache.get(index);
    if (!request) {
      request = Promise.resolve().then(() => loadPage(index)).catch(error => { cache.delete(index); throw error; });
      cache.set(index, request);
    }
    return request;
  }, [cache, loadPage]);
  const setPage = (next: number) => {
    const value = boundPage(next);
    if (controlledPage === undefined) { pending.current = value; setOwnPage(value); }
    if (value !== page) callbacks.current.onPageChange?.(value);
    if (value === page) pending.current = value;
  };
  const setZoom = (next: number) => {
    if (controlledZoom === undefined) setOwnZoom(next);
    onZoomChange?.(next);
  };
  useMeasure(() => {
    const element = viewport.current;
    if (!element) return;
    const measure = () => setBox({ width: element.clientWidth, height: element.clientHeight, top: element.scrollTop });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const previousGeometry = useRef(layouts);
  const previousControlled = useRef(controlledPage);
  useMeasure(() => {
    if (previousControlled.current !== controlledPage || previousGeometry.current !== layouts) pending.current = page;
    previousControlled.current = controlledPage; previousGeometry.current = layouts;
    if (pending.current !== null && viewport.current) {
      viewport.current.scrollTop = layouts[boundPage(pending.current) - 1]?.top ?? 0;
      pending.current = null;
      setBox(current => ({ ...current, top: viewport.current?.scrollTop ?? 0 }));
    }
  }, [page, layouts, controlledPage]);
  useEffect(() => { layouts.forEach((layout, index) => callbacks.current.onViewport?.(index + 1, layout)); }, [layouts]);
  const visible = visiblePages(layouts, Math.max(0, box.top - 16), box.height, 0).filter(index => {
    const layout = layouts[index]!;
    return Math.min(layout.top + layout.height, box.top + box.height - 16) - Math.max(layout.top, box.top - 16) >= layout.height / 3;
  }).map(index => index + 1).join(',');
  useEffect(() => { callbacks.current.onVisiblePagesChange?.(visible ? visible.split(',').map(Number) : []); }, [visible]);
  useEffect(() => () => callbacks.current.onVisiblePagesChange?.([]), []);
  return <div {...props} className="fx-pdf" role={props.role ?? 'region'} aria-label={props['aria-label'] ?? label}
    onKeyDown={event => {
      onKeyDown?.(event);
      if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.nativeEvent.isComposing || isTypingTarget(event.target)) return;
      // Controls and product-owned overlays keep their own keyboard behaviour.
      if ((event.target as HTMLElement).closest('button, a, [contenteditable], [role="menu"], [role="listbox"]')) return;
      const next = pageFromKey(event.key, page, count, readingDirection(event.currentTarget));
      if (next !== null) { event.preventDefault(); setPage(next); }
    }}>
    <div className="fx-pdf-toolbar" role="group" aria-label={m.documentControls}>
      <div className="fx-pdf-controls">
        <button type="button" className="fx-btn fx-btn-sm fx-btn-icon" aria-label={m.previousPage} disabled={page === 1} onClick={() => setPage(page - 1)}><Icon name="chevron-left" /></button>
        <span className="fx-pdf-position" role="status">{m.pageOf(page, count)}</span>
        <button type="button" className="fx-btn fx-btn-sm fx-btn-icon" aria-label={m.nextPage} disabled={page === count} onClick={() => setPage(page + 1)}><Icon name="chevron-right" /></button>
      </div>
      <div className="fx-pdf-controls">
        <button type="button" className="fx-btn fx-btn-sm fx-btn-icon" aria-label={m.zoomOut} disabled={zoom <= 0.5} onClick={() => setZoom(zoomStep(zoom, -1))}><Icon name="minus" /></button>
        <output className="fx-pdf-position" aria-label={m.zoom}>{m.zoomLevel(Math.round(zoom * 100))}</output>
        <button type="button" className="fx-btn fx-btn-sm fx-btn-icon" aria-label={m.zoomIn} disabled={zoom >= 3} onClick={() => setZoom(zoomStep(zoom, 1))}><Icon name="plus" /></button>
        <button type="button" className="fx-btn fx-btn-sm" disabled={zoom === 1} onClick={() => setZoom(1)}>{m.fitWidth}</button>
      </div>
    </div>
    <div className="fx-pdf-body" data-thumbnails={thumbnails || undefined}>
      {thumbnails && <PageStrip className="fx-pdf-thumbnails" pages={document.pages} load={load} label={label} page={page} onChoose={setPage} />}
      <div className="fx-pdf-viewport" ref={viewport} tabIndex={0} role="region" aria-label={m.readingHint(label)}
        onScroll={event => {
          const element = event.currentTarget;
          setBox(current => ({ ...current, top: element.scrollTop }));
          const next = pageAt(layouts, Math.max(0, element.scrollTop - 16) + Math.min(100, element.clientHeight / 3)) + 1;
          if (next !== page) { if (controlledPage === undefined) setOwnPage(next); callbacks.current.onPageChange?.(next); }
        }}>
        <div className="fx-pdf-pages" style={{ width: Math.max(box.width - 32, ...layouts.map(item => item.width)) }}>
          {layouts.map((layout, index) => <div key={index} className="fx-pdf-page" data-page={index + 1} style={{ width: layout.width, height: layout.height }}>
            {near.has(index) ? <PageCanvas index={index} viewport={layout} load={load} label={m.pageOf(index + 1, count)} onPaint={() => { if (!firstPaint.current) { firstPaint.current = true; callbacks.current.onFirstPagePainted?.(); } }} /> : <div className="fx-pdf-skeleton" aria-hidden="true"><span /><span /><span /></div>}
            {overlay?.(index + 1, layout)}
          </div>)}
        </div>
      </div>
    </div>
  </div>;
}
export interface PdfCropProps extends Omit<ComponentProps<'div'>, 'children'> {
  /** Document identity and scale-1 page sizes; null draws the region's shape while it loads. */
  document: PdfDocument | null;
  /** Loads a zero-based page and its renderer, as PdfPages takes it. */
  loadPage: PdfPageLoader;
  /** The one-based page the region is cut from, clamped to the document. */
  page: number;
  /** The region in scale-1 page units (the units of `document.pages`), so the crop shows the same
   * part of the page at any width; its width fills the frame and its height follows. */
  region: PdfRegion;
  /** What the region shows, read after its page: "the signature block" is spoken "Page 2, the signature block". */
  label: string;
}

/** One region of one page as a picture: the signature block beside a record, the page's edge implied
 * by the crop's own. Until it paints, and if a paint fails, the region is blank paper in its own shape:
 * a picture has no retry, and the whole document is a viewer's job. */
export function PdfCrop({ document, loadPage, page, region, label, className, style, ...props }: PdfCropProps) {
  const m = useLocale().messages.pdf;
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useMeasure(() => {
    const element = frame.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const count = document?.pages.length ?? 0;
  const index = Math.max(1, Math.min(count, Math.floor(page))) - 1;
  const size = document?.pages[index];
  const place = size ? cropPlacement(size, region) : null;
  const percent = (value: number) => `${value * 100}%`;
  return <div {...props} ref={frame} className={cx('fx-pdf-crop', className)} role="img" aria-label={m.pageRegion(index + 1, label)}
    style={{ ...style, aspectRatio: String(place?.ratio ?? region.width / region.height) }}>
    {size && place && width > 0 && <div className="fx-pdf-crop-page" aria-hidden="true" style={{ left: percent(place.left), top: percent(place.top), width: percent(place.width), height: percent(place.height) }}>
      <PageCanvas index={index} viewport={fitPage(size, width * place.width)} load={loadPage} label={m.pagePreview(index + 1)} preview />
    </div>}
  </div>;
}

/** `flow`: every page at the frame's width (at most 820px), in the page's own
 * scroll. A page paints once it comes within 600px of the screen, the way
 * Corsac's signing surface always has; geometry follows the frame's width. */
function FlowViewer({ document, loadPage, label, overlay, onViewport, onFirstPagePainted }: Pick<PdfPagesProps, 'loadPage' | 'label' | 'overlay' | 'onViewport' | 'onFirstPagePainted'> & { document: PdfDocument }) {
  const m = useLocale().messages.pdf;
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [near, setNear] = useState<ReadonlySet<number>>(() => new Set());
  const callbacks = useRef({ onViewport, onFirstPagePainted });
  callbacks.current = { onViewport, onFirstPagePainted };
  const firstPaint = useRef(false);
  const cache = useMemo(() => new Map<number, Promise<PdfPage>>(), [loadPage, document.id]);
  const load = useCallback((index: number) => {
    let request = cache.get(index);
    if (!request) {
      request = Promise.resolve().then(() => loadPage(index)).catch(error => { cache.delete(index); throw error; });
      cache.set(index, request);
    }
    return request;
  }, [cache, loadPage]);
  useMeasure(() => {
    const element = frame.current;
    if (!element) return;
    const measure = () => { if (element.clientWidth) setWidth(element.clientWidth); };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const layouts = useMemo(() => width ? pageLayouts(document.pages, Math.min(820, width), 1, 16) : [], [document.pages, width]);
  useEffect(() => { layouts.forEach((layout, index) => callbacks.current.onViewport?.(index + 1, layout)); }, [layouts]);
  useEffect(() => {
    const element = frame.current;
    if (!element || !layouts.length) return;
    if (typeof IntersectionObserver === 'undefined') { setNear(new Set(layouts.map((_, index) => index))); return; }
    const observer = new IntersectionObserver(entries => setNear(current => {
      const next = new Set(current);
      for (const entry of entries) if (entry.isIntersecting) next.add(Number((entry.target as HTMLElement).dataset.page) - 1);
      return next.size === current.size ? current : next;
    }), { rootMargin: '600px 0px' });
    element.querySelectorAll('.fx-pdf-page').forEach(page => observer.observe(page));
    return () => observer.disconnect();
  }, [layouts]);
  return <div ref={frame} className="fx-pdf-pages" role="region" aria-label={label}>
    {layouts.map((layout, index) => <div key={index} className="fx-pdf-page" data-page={index + 1} style={{ width: layout.width, height: layout.height }}>
      {near.has(index) ? <PageCanvas index={index} viewport={layout} load={load} label={m.pageOf(index + 1, layouts.length)} onPaint={() => { if (!firstPaint.current) { firstPaint.current = true; callbacks.current.onFirstPagePainted?.(); } }} /> : <div className="fx-pdf-skeleton" aria-hidden="true"><span /><span /><span /></div>}
      {overlay?.(index + 1, layout)}
    </div>)}
  </div>;
}

export interface PdfThumbnailsProps extends Omit<ComponentProps<'nav'>, 'children'> {
  /** Document identity and scale-1 page sizes, as PdfPages takes them. */
  document: PdfDocument;
  /** Loads a zero-based page and its renderer; each thumbnail paints as it nears view. */
  loadPage: PdfPageLoader;
  /** Accessible document name; the strip is named for its pages ("Q4 Renewal pages"). */
  label: string;
  /** Controlled current page, one-based and clamped to the document. */
  page?: number;
  /** Initial uncontrolled page, one-based; defaults to 1. */
  defaultPage?: number;
  /** Reports the page a person chose, one-based. The arrows only move focus; Enter, Space or a click chooses. */
  onPageChange?: (page: number) => void;
  /** Words under a page's number in the product's own terms, such as "7 fields" or "No fields"; they are read with the page too. */
  detail?: (page: number) => string | undefined;
}

/** A document's page strip on its own, beside a canvas the product draws (Corsac's builder): the current
 * page marked, a line of the product's words under each, and the arrows of PdfPages' own strip. */
export function PdfThumbnails({ document, loadPage, label, page: controlledPage, defaultPage = 1, onPageChange, detail, className, ...props }: PdfThumbnailsProps) {
  const [ownPage, setOwnPage] = useState(defaultPage);
  const page = Math.max(1, Math.min(document.pages.length, Math.floor(controlledPage ?? ownPage) || 1));
  return <PageStrip {...props} className={cx('fx-pdf-strip', className)} pages={document.pages} load={loadPage} label={label} page={page} detail={detail}
    onChoose={next => { if (controlledPage === undefined) setOwnPage(next); if (next !== page) onPageChange?.(next); }} />;
}

/** One tab stop, on the current page until an arrow moves it; leaving the strip returns it there. */
function PageStrip({ pages, load, label, page, onChoose, detail, onKeyDown, onBlur, ...props }: Omit<ComponentProps<'nav'>, 'children'> & { pages: readonly PdfPageSize[]; load: PdfPageLoader; label: string; page: number; onChoose: (page: number) => void; detail?: (page: number) => string | undefined }) {
  const m = useLocale().messages.pdf;
  const [focused, setFocused] = useState<number>();
  const stop = focused ?? page;
  return <nav {...props} aria-label={m.thumbnails(label)}
    onBlur={event => { onBlur?.(event); if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined); }}
    onKeyDown={event => {
      onKeyDown?.(event);
      if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      const next = stripFromKey(event.key, stop, pages.length, readingDirection(event.currentTarget));
      if (next === null) return;
      event.preventDefault();
      setFocused(next);
      event.currentTarget.querySelectorAll<HTMLElement>('.fx-pdf-thumbnail')[next - 1]?.focus();
    }}>
    {pages.map((size, index) => <Thumbnail key={index} index={index} size={size} load={load} current={page === index + 1} stop={stop === index + 1} detail={detail?.(index + 1)} onFocus={() => setFocused(index + 1)} onClick={() => onChoose(index + 1)} />)}
  </nav>;
}
function Thumbnail({ index, size, load, current, stop, detail, onFocus, onClick }: { index: number; size: PdfPageSize; load: PdfPageLoader; current: boolean; stop?: boolean; detail?: string; onFocus?: () => void; onClick: () => void }) {
  const m = useLocale().messages.pdf;
  const button = useRef<HTMLButtonElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const element = button.current;
    if (!element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => setNear(entries.some(entry => entry.isIntersecting)), { root: element.parentElement, rootMargin: '100px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const viewport = fitPage(size, 72);
  return <button ref={button} type="button" className="fx-pdf-thumbnail" aria-label={detail ? m.goToPageWith(index + 1, detail) : m.goToPage(index + 1)} aria-current={current ? 'page' : undefined} tabIndex={stop ? 0 : -1} onFocus={onFocus} onClick={onClick}>
    <span className="fx-pdf-thumbnail-paper" aria-hidden="true" style={{ width: viewport.width, height: viewport.height }}>{near && <PageCanvas index={index} viewport={viewport} load={load} label={m.pagePreview(index + 1)} preview />}</span>
    <span>{m.page(index + 1)}</span>
    {detail && <span className="fx-pdf-thumbnail-detail">{detail}</span>}
  </button>;
}
