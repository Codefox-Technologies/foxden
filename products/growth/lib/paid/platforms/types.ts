import type { AdAccountPlatform, AdConnectionPlatform } from "@/lib/db/schema";

/**
 * One module per platform behind one interface; every limit is in `./limits.ts`, never written elsewhere. Every
 * failure becomes one kind, decided from the platform's own code, never its message.
 */

export type AdErrorKind = "auth_revoked" | "forbidden" | "terms" | "not_eligible" | "rate_limited" | "transient" | "invalid" | "too_old" | "too_recent" | "gone";

export class AdPlatformError extends Error {
  constructor(
    readonly kind: AdErrorKind,
    /** The platform's own words, trimmed, never a token. */
    readonly detail: string,
    /**
     * The whole connection (its sign-in or key, the default), or one ad account behind it: with a service whose one key
     * reaches many accounts, the others still work.
     */
    readonly scope: "connection" | "account" = "connection",
    /** How long the service asked to be left alone (its `Retry-After`), when it said. */
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(detail);
  }
}
export const isAdPlatformError = (e: unknown): e is AdPlatformError => e instanceof AdPlatformError;

export interface Conn {
  id: string;
  platform: AdConnectionPlatform;
  creds: Record<string, unknown>;
}

export interface Account {
  id: string;
  platform: AdAccountPlatform;
  remoteId: string;
  loginId: string | null;
  name: string;
  termsTicked: boolean;
  config: Record<string, unknown>;
}

export interface RemoteAccount {
  platform: AdAccountPlatform;
  remoteId: string;
  loginId: string | null;
  name: string;
  currency: string | null;
  timeZone: string | null;
  /** What a route keeps on the account to reach it again (Zernio's own ids for it), never a secret. */
  config?: Record<string, unknown>;
}

export interface AccountCheck {
  currency: string | null;
  timeZone: string | null;
  state: "ready" | "needs_terms" | "not_eligible" | "exclusions_only";
  detail: string | null;
}

/** One person (or company) as a list takes them: the key Growth keeps them under, and what was sent to remove them. */
export interface HashedRow {
  key: string;
  sent: Record<string, string>;
  /**
   * Goes with an add and is never kept or compared: `granted` when their own yes names this platform, `unspecified`
   * otherwise. Zernio drops people in consent-required regions without a granted consent.
   */
  extra?: { region?: string; consent?: "granted" | "unspecified" };
}

export interface BatchAnswer {
  accepted: string[];
  refused: Array<{ key: string; why: string }>;
  /** Rows the platform took but could not read, when it says how many and not which (Zernio's `numInvalid`). */
  unreadable?: number;
}

export interface RemoteTarget {
  id: string;
  name: string;
  /** The kind of conversion it is locked to (Google's actions, LinkedIn's rules), or null. */
  type: string | null;
  active: boolean;
}

export type ClickIdKind = "gclid" | "gbraid" | "wbraid" | "fbc" | "li_fat_id" | "msclkid";

/** Only what matches the person, never an address. */
export interface OutEvent {
  /** Growth's id for this event at this account: the platform's de-duplication key, the same on every repeat. */
  id: string;
  name: string;
  time: Date;
  /** In the currency's major units, as the conversion's value set it. */
  value: number | null;
  currency: string | null;
  /** The address, trimmed, lower-cased and hashed (SHA-256 hex), where the platform matches by address. */
  emailSha256: string | null;
  clickIds: Partial<Record<ClickIdKind, string>>;
  /** Two letters, where known. */
  country: string | null;
  /** Granted when the person's own yes names the platform; otherwise no signal is sent. */
  consent: "granted" | null;
  sourceUrl: string | null;
  actionSource: "web" | "crm";
}

/**
 * `dropped`: the service kept it back (a consent rule). `pending`: the service is still retrying it, or its answer
 * did not say for certain; the event is read back (`readEvents`), never sent again.
 */
export interface EventAnswer {
  id: string;
  state: "sent" | "refused" | "failed" | "dropped" | "pending";
  detail: string | null;
}

export interface AdPlatform {
  id: AdConnectionPlatform;
  listAccounts(c: Conn): Promise<RemoteAccount[]>;
  checkAccount(c: Conn, a: Account, now: Date): Promise<AccountCheck>;
  /** `owner` is the audience's id: a list found at the platform is this audience's only when it carries it. */
  ensureList(c: Conn, a: Account, l: { name: string; kind: "people" | "companies"; remoteId: string | null; owner: string }, now: Date): Promise<{ remoteId: string; made: boolean }>;
  /** One batch, no larger than the platform's `audienceBatch`. `limitedDataUse` is Meta's only. */
  changePeople(c: Conn, a: Account, listId: string, op: "add" | "remove", rows: readonly HashedRow[], now: Date, opts?: { limitedDataUse?: boolean }): Promise<BatchAnswer>;
  /** Deleted where the platform can, emptied where it cannot; `gone` when it is not there. */
  emptyOrDeleteList(c: Conn, a: Account, listId: string, now: Date): Promise<void>;
  /** The platform's own size figure, in its words, or null when it gives none. */
  listSize(c: Conn, a: Account, listId: string, now: Date): Promise<{ words: string; value: number | null; building: boolean } | null>;
  /**
   * Where the platform takes companies only as the full list (LinkedIn through Zernio). A route without it takes
   * companies through `changePeople`.
   */
  replaceCompanies?(c: Conn, a: Account, l: { name: string; remoteId: string | null; owner: string }, rows: readonly HashedRow[], now: Date): Promise<{ remoteId: string; made: boolean }>;
  listTargets(c: Conn, a: Account, now: Date): Promise<RemoteTarget[]>;
  /** A setting in the company's own ad account, not a send. */
  makeRule(c: Conn, a: Account, r: { name: string; type: string }, now: Date): Promise<RemoteTarget>;
  sendEvents(c: Conn, a: Account, target: ConversionTargetRef, events: readonly OutEvent[], now: Date): Promise<EventAnswer[]>;
  readEvents?(c: Conn, a: Account, target: ConversionTargetRef, eventIds: readonly string[], now: Date): Promise<EventAnswer[]>;
  /** An event sent before, restated with a new value or taken back, where the platform takes corrections. */
  correctEvent(c: Conn, a: Account, eventId: string, change: { value: number | null; currency: string | null } | "retract", now: Date): Promise<"done" | "not_supported">;
  /**
   * Days are the account's own. `pendingFrom`: the service is still importing the history from that day back, and
   * answered only the part it has.
   */
  /**
   * `opts.after` continues after that campaign. `incomplete` with `next` when campaigns are left, and the service's
   * `retryAfterSeconds` when it refused for now.
   */
  readSpend(c: Conn, a: Account, from: string, to: string, now: Date, opts?: { after?: string | null }): Promise<{ rows: SpendRow[]; pendingFrom: string | null; incomplete?: boolean; next?: string | null; retryAfterSeconds?: number | null }>;
}

export interface SpendRow {
  campaignRemoteId: string;
  campaignName: string;
  status: string | null;
  day: string;
  currency: string;
  costMicros: bigint;
  impressions: number | null;
  clicks: number | null;
}

export interface ConversionTargetRef {
  id: string;
  eventName: string;
}
