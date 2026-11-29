/**
 * An item's controls (design §11.7): downloads on or off, PDFs stamped with the visitor's address, printing
 * on or off. Each is the item's own setting, starting from the room's preset. They deter and they trace;
 * they cannot stop a screenshot or a copy of what is on screen, and the room says so to its owner rather
 * than promising otherwise.
 */
export interface Controls {
  downloads: boolean;
  watermark: boolean;
  print: boolean;
}

/** The line stamped on a watermarked PDF: who it was made for, and when. */
export const stampLine = (address: string, at: Date) => `Prepared for ${address} · ${at.toISOString().slice(0, 10)}`;
