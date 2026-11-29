/** The words of PdfPages: LocaleProvider's messages.pdf. A function receives
 * what it must place in the sentence, so a translation can reorder or
 * pluralise it. The document's label reaches each function as the product
 * wrote it. */
export interface PdfMessages {
  /** The document is still arriving. */
  loadingDocument: (label: string) => string;
  /** The document has loaded and holds no pages. */
  noPages: (label: string) => string;
  /** One page is still painting, given that page's name (pageOf). */
  loadingPage: (page: string) => string;
  /** A page could not be painted, given that page's name (pageOf). */
  notDisplayed: (page: string) => string;
  tryAgain: string;
  /** The toolbar's group. */
  documentControls: string;
  previousPage: string;
  nextPage: string;
  /** The current position, and each page's accessible name. */
  pageOf: (page: number, count: number) => string;
  zoomOut: string;
  zoom: string;
  zoomIn: string;
  /** The zoom readout, given a whole percentage. */
  zoomLevel: (percent: number) => string;
  fitWidth: string;
  /** The thumbnails' navigation. */
  thumbnails: (label: string) => string;
  /** The scrolling viewport, which takes the paging keys. */
  readingHint: (label: string) => string;
  goToPage: (page: number) => string;
  /** A thumbnail's name when the product writes a line under it ("7 fields"). */
  goToPageWith: (page: number, detail: string) => string;
  pagePreview: (page: number) => string;
  /** A thumbnail's caption. */
  page: (page: number) => string;
  /** A crop's accessible name: the page it is cut from, then what the region
   * shows as the product wrote it ("the signature block"). */
  pageRegion: (page: number, region: string) => string;
}

/** The English words, exactly as the library wrote them before they moved here. */
export const PDF_MESSAGES: PdfMessages = {
  loadingDocument: label => `Loading ${label}…`,
  noPages: label => `${label} has no pages.`,
  loadingPage: page => `Loading ${page.toLowerCase()}`,
  notDisplayed: page => `${page} could not be displayed.`,
  tryAgain: 'Try again',
  documentControls: 'Document controls',
  previousPage: 'Previous page',
  nextPage: 'Next page',
  pageOf: (page, count) => `Page ${page} of ${count}`,
  zoomOut: 'Zoom out',
  zoom: 'Zoom',
  zoomIn: 'Zoom in',
  zoomLevel: percent => `${percent}%`,
  fitWidth: 'Fit width',
  thumbnails: label => `${label} pages`,
  readingHint: label => `${label}, use Page Up and Page Down to read`,
  goToPage: page => `Go to page ${page}`,
  goToPageWith: (page, detail) => `Go to page ${page}, ${detail}`,
  pagePreview: page => `Preview of page ${page}`,
  page: page => `Page ${page}`,
  pageRegion: (page, region) => `Page ${page}, ${region}`,
};
