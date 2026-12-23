import type { NetworkId } from "./networks/types";

/**
 * One service at a time. Client-safe. `SERVICE_REACH` is the one table of what each service does on each network,
 * from each service's own pages; "(U)" marks a number the pages do not settle. A network missing from a row is not
 * reached; one with `gap` cannot be posted to now.
 */

export type ServiceId = "upload_post" | "outstand" | "zernio";
export const SERVICE_IDS: readonly ServiceId[] = ["upload_post", "outstand", "zernio"];
export const isServiceId = (v: unknown): v is ServiceId => typeof v === "string" && (SERVICE_IDS as readonly string[]).includes(v);

export interface ServiceInfo {
  id: ServiceId;
  name: string;
  site: string;
  /** Outstand's address is (U): its docs name the dashboard but not this page's address. */
  dashboard: string;
  price: string;
  summary: string;
  ownAccounts: string;
  ownApp?: string;
}

export const SERVICES: Readonly<Record<ServiceId, ServiceInfo>> = {
  upload_post: {
    id: "upload_post",
    name: "Upload-Post",
    site: "https://www.upload-post.com",
    dashboard: "https://app.upload-post.com/manage-users",
    price: "Free for 2 profiles and 10 posts a month; Basic is 24 USD a month (16 paid yearly) for 5 profiles and unlimited posts.",
    summary: "12 networks, not Reddit. Free for 2 profiles, then 24 USD a month.",
    ownAccounts:
      "Each person's own accounts are a profile of their own there, and Basic has 5 profiles with the company's. The page a person connects their own accounts on is Upload-Post's white-label page, listed from its Professional plan (50 USD a month); whether Basic opens it is not yet confirmed.",
  },
  outstand: {
    id: "outstand",
    name: "Outstand",
    site: "https://www.outstand.so",
    dashboard: "https://www.outstand.so/app",
    price: "19 USD a month with 3,000 posts, then 0.007 USD a post; accounts are unlimited.",
    summary: "7 networks, and X, Google Business Profile and Reddit with the company's own app. 19 USD a month.",
    ownAccounts: "People's own accounts cost nothing more there (accounts are unlimited). Outstand has no profiles: each person's accounts are tagged with them.",
    ownApp: "X, Google Business Profile and Reddit need the company's own app at Outstand; Upload-Post and Zernio reach X and Google Business Profile without one.",
  },
  zernio: {
    id: "zernio",
    name: "Zernio",
    site: "https://zernio.com",
    dashboard: "https://zernio.com/dashboard",
    price: "2 accounts free, then 6 USD an account a month (the 3rd to the 10th) and 3 USD up to the 100th.",
    summary: "12 networks, not Reddit. 2 accounts free, then 6 USD an account a month.",
    ownAccounts: "Each person's own account counts as one more account there (its profiles are free).",
  },
};

export interface Reach {
  text: boolean;
  /** 0: none. */
  pictures: number;
  video: boolean;
  comment: boolean;
  /** True, or why this service cannot (X and Threads only). */
  thread?: true | string;
  /** Listed by the service but not postable now: the composer's stop. */
  gap?: string;
  /** The composer's advice. */
  advice?: string;
  /** The network's place may be left to the service's default (Zernio's). */
  placeOptional?: true;
  /** X only. */
  replies?: true;
}

const R = (text: boolean, pictures: number, video: boolean, comment: boolean, more: Pick<Reach, "gap" | "advice" | "placeOptional" | "thread" | "replies"> = {}): Reach => ({ text, pictures, video, comment, ...more });

const NO_LIST = "it splits a long text itself and takes no list of posts";

/** Bluesky and Mastodon are left out of every row on purpose: they stay direct. */
export const SERVICE_REACH: Readonly<Record<ServiceId, Partial<Record<NetworkId, Reach>>>> = {
  // Picture counts for LinkedIn, Facebook and Instagram are not stated by Upload-Post: the networks' own (U).
  upload_post: {
    linkedin: R(true, 20, true, true),
    facebook: R(true, 10, true, true),
    instagram: R(false, 20, true, true),
    // No list of posts: a long text is split by Upload-Post itself.
    threads: R(true, 20, true, true, { thread: NO_LIST }),
    x: R(true, 4, true, true, { thread: NO_LIST, replies: true, advice: "Upload-Post takes every link out of a post to X unless the company has its X Links add-on (19 USD a month)." }),
    tiktok: R(false, 35, true, true),
    youtube: R(false, 0, true, true),
    pinterest: R(false, 5, true, false),
    google_business: R(true, 1, true, false),
    reddit: R(true, 20, true, false, { gap: "Upload-Post cannot post to Reddit at the moment: it answers every Reddit post that Reddit is unavailable for now." }),
    telegram: R(true, 10, true, false),
    discord: R(true, 10, true, false),
    slack: R(true, 0, false, false),
  },
  // A first comment is a second container. Reddit takes words and links only; one picture a pin (U).
  outstand: {
    linkedin: R(true, 20, true, true),
    facebook: R(true, 10, true, true),
    instagram: R(false, 20, true, false),
    threads: R(true, 20, true, true, { thread: "on Threads it hangs every reply under the first post, not one under the other" }),
    x: R(true, 4, true, true, { thread: "when a reply fails it sends the next one anyway and does not say which is missing", advice: "X through Outstand works only with the company's own X app set up there." }),
    tiktok: R(false, 35, true, false),
    youtube: R(false, 0, true, false),
    pinterest: R(false, 1, true, false),
    google_business: R(true, 1, true, false, { advice: "Google Business Profile through Outstand works only with the company's own Google app set up there." }),
    reddit: R(true, 0, false, true, { advice: "Reddit through Outstand works only with the company's own Reddit app set up there, and takes words and links, no pictures." }),
  },
  zernio: {
    linkedin: R(true, 20, true, true),
    facebook: R(true, 10, true, true),
    instagram: R(false, 20, true, true),
    // `platformSpecificData.threadItems`.
    threads: R(true, 10, true, false, { thread: true }),
    x: R(true, 4, true, false, { thread: true, replies: true }),
    tiktok: R(false, 35, true, false),
    youtube: R(false, 0, true, false),
    // A pin without a board goes on the account's first board, a Reddit post without a subreddit in its default one.
    pinterest: R(false, 1, true, false, { placeOptional: true }),
    google_business: R(true, 1, false, false),
    reddit: R(true, 20, true, false, { gap: "Zernio cannot post to Reddit at the moment: Reddit has blocked third-party apps from its API, in Zernio's own words.", placeOptional: true }),
    telegram: R(true, 10, true, false),
    discord: R(true, 10, false, false),
    slack: R(true, 0, false, false),
  },
};

/** Null when it does not reach it. */
export const reachOf = (service: ServiceId, network: NetworkId): Reach | null => SERVICE_REACH[service][network] ?? null;

/**
 * By the network's own post id, so a post made by hand and marked with its link has figures. Upload-Post documents
 * it; Outstand reads only by its own post id; Zernio is not confirmed.
 */
export const READS_FIGURES_BY_LINK: Readonly<Record<ServiceId, boolean>> = { upload_post: true, outstand: false, zernio: false };

/**
 * Null when it can. Such a line is posted by hand, never a stop. An Outstand account on X, Google Business Profile or
 * Reddit is not one: it is only listed once the company's own app is set up there.
 */
export const cannotPostThere = (a: { service?: ServiceId | null; network: NetworkId }): string | null => (a.service ? (reachOf(a.service, a.network)?.gap ?? null) : null);

export const networksOf = (service: ServiceId): NetworkId[] => Object.keys(SERVICE_REACH[service]) as NetworkId[];

export function reachWords(service: ServiceId, label: (n: NetworkId) => string): { posts: string; cannot: string | null } {
  const rows = SERVICE_REACH[service];
  const posts = networksOf(service).filter((n) => !rows[n]!.gap);
  const cannot = networksOf(service).filter((n) => rows[n]!.gap);
  const list = (ns: NetworkId[]) => (ns.length > 1 ? `${ns.slice(0, -1).map(label).join(", ")} and ${label(ns.at(-1)!)}` : ns.map(label).join(""));
  return { posts: list(posts), cannot: cannot.length ? `${list(cannot)}: not at the moment` : null };
}

/** An account that names none is Zernio's. */
export const serviceOfAccount = (row: { config: Record<string, unknown> }): ServiceId => (isServiceId(row.config.service) ? row.config.service : "zernio");

/** The same for one person every time: Growth keeps no mapping. */
export const personKey = (userId: string): string => `growth-person-${userId.replace(/[^A-Za-z0-9_-]/g, "-")}`;
export const isPersonKey = (key: string | null | undefined): boolean => !!key && key.startsWith("growth-person-");
