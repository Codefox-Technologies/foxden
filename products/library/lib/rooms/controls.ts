/** The line stamped on a watermarked PDF: who it was made for, and when. */
export const stampLine = (address: string, at: Date) => `Prepared for ${address} · ${at.toISOString().slice(0, 10)}`;
