/**
 * The brand moment's wire shape — what the private Sidecar panel is told.
 *
 * Note what is NOT here: no media bytes, no source logo, no bot id, no bot
 * origin, no provider identity, no error text. The browser is shown a status,
 * a provenance line it can read back to the operator, and an opaque asset id
 * it may ask the app (never the bot-service) to stream. Every id in this file
 * is a handle the SERVER resolves against the tenant; none of them is a
 * capability on their own.
 */

export type BrandMomentStatus = "idle" | "composing" | "ready" | "failed";

/** Where the source material came from. Shown to the operator, never inferred. */
export type BrandMomentSourceOrigin = "manual" | "brand-kit";

export interface BrandMomentSource {
  /** What the operator called it — a company name, not a claim about them. */
  label: string;
  /** The domain it was looked up under, when there was one. */
  domain?: string;
  origin: BrandMomentSourceOrigin;
  /** `#rrggbb`, normalised server-side. */
  accent: string;
}

export interface BrandMomentView {
  status: BrandMomentStatus;
  /**
   * Whether THIS viewer may compose, present or discard.
   *
   * Answered by the server rather than derived in the browser, because the
   * browser cannot derive it: the session it holds carries a user id but no
   * role, so a client-side check would offer the controls to the owner and
   * silently withhold them from an admin who is equally entitled. It is
   * advisory in the security sense — every mutation is re-checked server-side —
   * and authoritative in the UI sense.
   */
  canOperate: boolean;
  source?: BrandMomentSource;
  /**
   * Opaque, tenant-scoped handle for the composed clip. Present only when the
   * artifact has been validated — a preview is never offered for media that
   * has not been probed and accepted (see server/compose.ts).
   */
  assetId?: string;
  durationMs?: number;
  sizeBytes?: number;
  /** The server-owned motion template that produced it. */
  templateVersion?: string;
  /** A CODE, for the UI to phrase. Never an encoder's or provider's own words. */
  errorCode?: string;
  /**
   * Whether there is a live bot in this meeting to present ON — not whether it
   * is already holding the clip.
   *
   * The distinction is deliberate. Whether a given bot still has the bytes is
   * the bot-service's business and it changes underneath us (a restart, a TTL,
   * a replica swap), so tracking it here would mean showing an operator a
   * confident answer that is sometimes wrong. Instead `present` re-uploads
   * before it plays, every time — cheap when the clip is already there — and
   * this field answers the only question the button actually needs.
   */
  held: boolean;
  /** Audit, not decoration: how often and when this went in front of a call. */
  presentCount: number;
  presentedAt?: string;
  updatedAt?: string;
}
