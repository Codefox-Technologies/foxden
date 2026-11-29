import { logicalKey, type LocaleDirection } from './locale-defaults.ts';
import { rowsMeeting } from './virtual-rows.ts';

/** PDF geometry in CSS pixels. Page indices are zero-based here and at the
 * loadPage port; the viewer's public page value and labels are one-based. */
export interface PdfPageSize { width: number; height: number }
export interface PdfViewport extends PdfPageSize { scale: number }
export interface PdfPageLayout extends PdfViewport { top: number }
export const PDF_ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3] as const;
export function clampZoom(zoom: number): number {
  return Number.isFinite(zoom) ? Math.min(3, Math.max(0.5, zoom)) : 1;
}
export function zoomStep(zoom: number, direction: -1 | 1): number {
  const value = clampZoom(zoom);
  return direction === 1 ? PDF_ZOOM_STEPS.find(step => step > value) ?? 3
    : [...PDF_ZOOM_STEPS].reverse().find(step => step < value) ?? 0.5;
}
export function fitPage(page: PdfPageSize, availableWidth: number, zoom = 1): PdfViewport {
  if (!Number.isFinite(page.width) || !Number.isFinite(page.height) || page.width <= 0 || page.height <= 0) throw new RangeError('PDF page dimensions must be positive and finite');
  const width = Math.max(0, Number.isFinite(availableWidth) ? availableWidth : 0) * clampZoom(zoom);
  const scale = width / page.width;
  return { width, height: page.height * scale, scale };
}
export function pageLayouts(pages: readonly PdfPageSize[], width: number, zoom = 1, gap = 20): PdfPageLayout[] {
  let top = 0;
  return pages.map(page => {
    const layout = { ...fitPage(page, width, zoom), top };
    top += layout.height + Math.max(0, gap);
    return layout;
  });
}
/** A region of one page in scale-1 page units, the units of PdfPageSize. */
export interface PdfRegion { x: number; y: number; width: number; height: number }
/** Where the whole page sits inside a crop of one region, as fractions of the
 * crop's own box (a negative left or top lies outside it), so the crop shows
 * the same region at any width. A region is clamped to its page. */
export function cropPlacement(page: PdfPageSize, region: PdfRegion): { left: number; top: number; width: number; height: number; ratio: number } {
  fitPage(page, 0);
  const x = Math.min(page.width, Math.max(0, region.x)), y = Math.min(page.height, Math.max(0, region.y));
  const width = Math.min(page.width - x, region.width), height = Math.min(page.height - y, region.height);
  if (!(width > 0 && height > 0)) throw new RangeError('A PDF region must overlap its page');
  return { left: -x / width, top: -y / height, width: page.width / width, height: page.height / height, ratio: width / height };
}
/** Half-open intervals exclude a page that only touches the viewport edge.
 * Pages are rows of a known height, so the window is virtual-rows' search. */
export function visiblePages(pages: readonly PdfPageLayout[], scrollTop: number, height: number, overscan = 600): number[] {
  if (height <= 0) return [];
  const { start, end } = rowsMeeting(pages, Math.max(0, scrollTop - Math.max(0, overscan)), scrollTop + height + Math.max(0, overscan));
  return Array.from({ length: end - start }, (_, i) => start + i);
}
export function pageAt(pages: readonly PdfPageLayout[], position: number): number {
  if (!pages.length) return -1;
  const found = pages.findIndex(page => page.top + page.height > position);
  return found < 0 ? pages.length - 1 : found;
}
/** Under rtl the document reads from the right, so ArrowLeft turns to the next page. */
export function pageFromKey(input: string, current: number, count: number, direction: LocaleDirection = 'ltr'): number | null {
  if (!count) return null;
  const key = logicalKey(input, direction);
  if (key === 'Home') return 1;
  if (key === 'End') return count;
  if (key === 'PageDown' || key === 'ArrowRight') return Math.min(count, current + 1);
  if (key === 'PageUp' || key === 'ArrowLeft') return Math.max(1, current - 1);
  return null;
}
/** A page strip runs down the page, so ArrowDown and ArrowUp step through it too; every other key is pageFromKey's. */
export function stripFromKey(input: string, current: number, count: number, direction: LocaleDirection = 'ltr'): number | null {
  if (!count) return null;
  if (input === 'ArrowDown') return Math.min(count, current + 1);
  if (input === 'ArrowUp') return Math.max(1, current - 1);
  return pageFromKey(input, current, count, direction);
}
