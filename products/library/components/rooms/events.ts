/**
 * What a room's pages tell whoever listens about what is on screen (design §11.5): a PDF's pages and an
 * artifact's sections, as they come into view and leave it, and the reader's own input inside a frame.
 * Window events, so the reader components (RoomPdf, RoomArtifact) never import the tracker: phase 2's
 * visits work fills RoomTracker, which listens, and edits neither.
 */
export const ROOM_PDF_PAGE = "library:room-pdf-page";
export const ROOM_SECTION = "library:room-section";
/** The reader did something inside an item's frame (a custom room's page, an artifact), which the page itself never hears. */
export const ROOM_ACTIVE = "library:room-active";

export interface RoomPdfPageDetail {
  item: string;
  page: number;
  pages: number;
  visible: boolean;
}

export interface RoomActiveDetail {
  item: string;
}

export interface RoomSectionDetail {
  item: string;
  section: string;
  visible: boolean;
}

export const emitRoom = <T>(name: string, detail: T) => window.dispatchEvent(new CustomEvent<T>(name, { detail }));
