/**
 * Which area owns which migration numbers. Files apply in name order and are keyed by name, so a block is never
 * renumbered and a gap is harmless. `lib/areas/areas.test.ts` fails a file outside every block.
 *
 * A database may apply a block's lower-numbered files after another block's. So a file that redefines a CHECK (or
 * anything else another block may have changed) restates every value any block added, never only its own.
 */
export const MIGRATION_BLOCKS = [
  { owner: "release 1", from: 1, to: 99 },
  { owner: "journeys", from: 100, to: 119 },
  { owner: "pages", from: 120, to: 139 },
  { owner: "studio", from: 140, to: 159 },
  { owner: "social", from: 160, to: 179 },
  { owner: "feedback", from: 180, to: 199 },
  { owner: "fixes", from: 200, to: 239 },
  { owner: "listening", from: 240, to: 259 },
  { owner: "revenue", from: 260, to: 279 },
  { owner: "blog", from: 280, to: 299 },
  { owner: "paid", from: 300, to: 319 },
  { owner: "outbound", from: 320, to: 339 },
  { owner: "round A", from: 340, to: 349 },
  { owner: "emails", from: 350, to: 369 },
  { owner: "delivery", from: 370, to: 389 },
  { owner: "social", from: 390, to: 409 },
  { owner: "journeys", from: 410, to: 429 },
  { owner: "small wins", from: 430, to: 449 },
  { owner: "round B", from: 450, to: 459 },
  { owner: "outgoing events", from: 460, to: 469 },
  { owner: "analytics", from: 470, to: 489 },
  { owner: "scoring", from: 490, to: 509 },
  { owner: "outbound", from: 510, to: 519 },
  { owner: "surveys", from: 520, to: 539 },
  { owner: "posting services", from: 540, to: 559 },
  { owner: "compliance", from: 560, to: 579 },
  { owner: "round B joins", from: 580, to: 599 },
  { owner: "after round B", from: 600, to: 619 },
  { owner: "live ads (Zernio)", from: 620, to: 639 },
  { owner: "social video", from: 640, to: 659 },
  { owner: "pages depth", from: 660, to: 679 },
  { owner: "watching and timing", from: 680, to: 699 },
  { owner: "languages", from: 700, to: 719 },
  { owner: "reports", from: 720, to: 739 },
  { owner: "plans", from: 740, to: 749 },
  { owner: "home", from: 750, to: 751 },
  { owner: "plans", from: 752, to: 759 },
  { owner: "after round B", from: 760, to: 761 },
  { owner: "plans", from: 762, to: 769 },
  { owner: "after round B", from: 770, to: 9999 },
] as const;

/** The owner of a migration's number (`0241_inbox.sql` is listening's), or null for a number in no block. */
export function migrationOwner(file: string): string | null {
  const n = Number(/^(\d{4})_/.exec(file)?.[1] ?? NaN);
  return MIGRATION_BLOCKS.find((b) => n >= b.from && n <= b.to)?.owner ?? null;
}
