import { HEAD } from "@/lib/brand/head";
import { waitingWords } from "@/lib/outward/words";

/** Client-safe: it imports nothing but the app's name. */

export const BROKEN_REASONS = ["expired", "revoked", "permission", "not_approved", "gone", "owner_left", "unreadable", "server_gone", "service_changed"] as const;
export type BrokenReason = (typeof BROKEN_REASONS)[number];

export function brokenSentence(reason: string | null, network: string, opts: { on?: string; lasts?: string } = {}): string {
  const on = opts.on ? ` on ${opts.on}` : "";
  switch (reason) {
    case "expired":
      return `${network} ended this connection${on}${opts.lasts ? ` (${network} connections last ${opts.lasts})` : ""}. Posts for it do not go until it is reconnected; then publish them again.`;
    case "revoked":
      return `${network} ended this connection${on}: its access was taken back, or the password changed. Reconnect it.`;
    case "permission":
      return `${network} no longer lets this connection post. Reconnect it, and allow posting when ${network} asks.`;
    case "not_approved":
      return `${network} has not allowed this app to post here yet.`;
    case "gone":
      return `This account or page no longer exists on ${network}, or you no longer manage it.`;
    case "owner_left":
      return `Its owner no longer has access to ${HEAD.name}, so it was disconnected.`;
    case "unreadable":
      return `${HEAD.name} can no longer read this connection's sign-in (the server's secret changed). Reconnect it.`;
    case "server_gone":
      return "Its server has not answered for three days. Reconnect it when the server is back.";
    case "service_changed":
      return "It was added through the company's earlier posting service, so it does not post now. Add it again through the service chosen on Settings, Connections.";
    default:
      return `${network} stopped accepting this connection. Reconnect it.`;
  }
}

/** With its offset (or Z), so it is never read on the server's own clock. */
export const INSTANT_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
export const TIME_HOW = 'Give the time with its offset, such as "2026-12-11T09:00:00+00:00" (or "...Z" for UTC): a time without one could be read on the wrong clock.';

export const SOCIAL_REFUSE = {
  connectedTwice: (handle: string, network: string, how: string) => `${handle} is already connected ${how} (${network}). One Page is connected one way: disconnect that one first.`,
  notFound: "No account has that id: list_social_accounts names them.",
  companyConnect: `Only a person who can manage ${HEAD.name} can connect or disconnect the company's accounts. Anyone can connect their own.`,
  someoneElse: "Only its owner, or a person who can manage the company's accounts, can disconnect a person's own account.",
  agentConnect: "An account is connected by a person, on Social, Accounts: it takes a sign-in or a password that no tool carries.",
  differentAccount: (network: string) => `This signs in as a different ${network} account from the one connected before. Connect it as a new account.`,
  already: (network: string) => `That ${network} account is already connected here.`,
  disconnected: "This account was disconnected. Connect it again to post to it.",
  practiceOff: "Practice accounts work only where the practice network is set up (the preview and the tests).",
  noServer: "Give the server's address, such as mastodon.social.",
  noHandle: "Give the account's handle, such as you.bsky.social, and an app password made for this app.",
  noToken: "Paste the access token the server made under Preferences, Development.",
  signInLost: "The sign-in did not come back as it left (it took over 10 minutes, or it was started by someone else). Start it again.",
} as const;

export const WHOSE = ["company", "mine", "everyone"] as const;
export type Whose = (typeof WHOSE)[number];

export const PRACTICE_LINE = "Practice account: nothing is published.";
export const PRACTICE_SERVICE_LINE = "Practice service: nothing is published.";

export const MENDED_LINE = "Its posts go again. A post that did not go to it meanwhile goes with Publish again, on the post's page.";

export const POST_STATE_COPY = {
  draft: { label: "Draft", tone: "neutral" },
  // The tools' and the filter's word; a post's own mark says `waitingWords(decide)` for its viewer.
  waiting: { label: waitingWords(false), tone: "warning" },
  scheduled: { label: "Scheduled", tone: "info" },
  publishing: { label: "Publishing", tone: "info" },
  published: { label: "Published", tone: "success" },
  partly_published: { label: "Partly published", tone: "warning" },
  failed: { label: "Did not go", tone: "danger" },
} as const;
/** Nothing known to have gone and at least one account not known: a person looks. */
export const POST_NOT_KNOWN_COPY = { label: "Not known", tone: "warning" } as const;

export const TARGET_STATE_COPY = {
  queued: { label: "Waiting for its turn", tone: "neutral" },
  publishing: { label: "Publishing", tone: "info" },
  published: { label: "Published", tone: "success" },
  failed: { label: "Did not go", tone: "danger" },
  unknown: { label: "Not known", tone: "warning" },
  skipped: { label: "Left out", tone: "neutral" },
  // A line is by_hand only once its time has come.
  by_hand: { label: "Overdue: post it by hand", tone: "warning" },
} as const;

export const linesTitle = (states: readonly string[]): string => (states.some((s) => s === "queued" || s === "publishing" || s === "by_hand") ? "Where it goes" : "Where it went");

export const BY_HAND_COPY = {
  due: { key: "due", label: "Post it by hand", tone: "info" },
  overdue: { key: "overdue", label: TARGET_STATE_COPY.by_hand.label, tone: "warning" },
  posted: { key: "posted", label: "Posted by hand", tone: "success" },
} as const;

/**
 * Null when its own state's words say it. Overdue while any line waits for its person; before its time, only when
 * every line goes by hand.
 */
export function byHandCopy(state: string, lines: readonly { hand: boolean; state?: string | null; marked?: boolean }[]): { key: "due" | "overdue" | "posted"; label: string; tone: "info" | "warning" | "success" } | null {
  if (!lines.some((l) => l.hand)) return null;
  const waiting = lines.filter((l) => l.state === "by_hand").length;
  if (waiting && lines.every((l) => l.hand)) return BY_HAND_COPY.overdue;
  // A mixed post says each part.
  if (waiting) {
    const n = (s: string) => lines.filter((l) => l.state === s).length;
    const parts = [n("published") ? `${n("published")} posted` : null, n("failed") ? `${n("failed")} did not go` : null, n("unknown") ? `${n("unknown")} not known` : null, `${waiting} to post by hand`].filter((p): p is string => !!p);
    return { key: "overdue", label: parts.join(", "), tone: "warning" };
  }
  if (state === "scheduled" && lines.every((l) => l.hand)) return BY_HAND_COPY.due;
  if (state === "published" && lines.every((l) => l.marked)) return BY_HAND_COPY.posted;
  return null;
}

const joinWords = (xs: readonly string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

export function handParts(network: string, has: { title: boolean; place: boolean; link: boolean; pictures: boolean; document?: boolean }): string[] {
  return [has.title ? "the title" : null, has.place ? (network === "pinterest" ? "the board" : "the subreddit") : null, "the words", has.link ? "the link" : null, has.pictures ? "the pictures" : null, has.document ? "the PDF" : null].filter((x): x is string => !!x);
}

export const BY_HAND = {
  line: `Posted by hand: ${HEAD.name} sends nothing, and tells its person at its time.`,
  noFigures: `${HEAD.name} reads no figures for posts made by hand.`,
  ownerLeft: "Not posted: its owner left.",
  yourself: (network: string, at: string | null, parts: readonly string[], whose: "company" | "mine") =>
    whose === "mine"
      ? `${network}: you post this one yourself. ${at ? `At ${at}` : "At its time"} you are reminded, with ${joinWords(parts)} to copy, then you mark it posted.`
      : `${network}: the company posts this one by hand. ${at ? `At ${at}` : "At its time"} its managers are reminded, with ${joinWords(parts)} to copy, then one of them marks it posted.`,
  why: { manual: "This account is only ever posted to by hand.", chosen: "You chose to post this one yourself." },
  /** A note, never a stop. */
  note: (network: string, handle: string) => `${network}, ${handle}: posted by hand, nothing is sent there.`,
  due: (where: string) => `Post it by hand on ${where}`,
  dueBody: "Its time has come: copy its words and pictures from its page, post it yourself, then mark it posted.",
  marked: "Marked as posted.",
  refuse: {
    agent: "Only a person marks a post as posted by hand: an assistant may draft it.",
    tool: (href: string) => `A person marks a line posted by hand, on the post's page (${href}): never through a tool, whoever's connection it is.`,
    who: `Only its owner marks a post on a person's own account as posted; the company's, a person who can manage ${HEAD.name}.`,
    notDue: "That account's line is not waiting to be posted by hand.",
    link: "Give the live post's link as an https address, or leave it empty.",
    name: "Name the network, such as Snapchat.",
    handle: "Give the account's name or handle as people know it.",
  },
} as const;

export const POST_LIMITS = { name: 120, text: 63_206, note: 1000, reason: 500, link: 2000, alt: 4086, media: 20, accounts: 20, parts: 25 } as const;

export const UNTITLED_POST = "Untitled post";

export const POST_REFUSE = {
  notFound: "No post has that id: list_posts, or the Posts page, names them.",
  published: "Part of this post has gone out, so it is no longer changed: what went is what people saw. Duplicate it to write another.",
  publishing: "This post is going out now: nothing about it changes until it has.",
  agentOwn: "An agent has no accounts of its own: write the post as the company's.",
  accountsWhose: "A post goes as the company or as you, not both: choose the company's accounts, or your own. Duplicate it for the other.",
  accountUnknown: "One of those accounts is not connected here: list_social_accounts names them.",
  noAccounts: "Choose at least one account to post to.",
  deleteWho: "A draft is deleted by its writer, or a person who can manage the company's posts (a person's own post: its writer or its owner).",
  deleteDraft: "Only a draft is deleted. A post that waits or is scheduled goes back to draft first; one that went out stays, as the record of what went.",
  timePassed: "That time has passed. Choose a time to come.",
  tooFar: "Plan it at most a year ahead.",
  scheduledTime: "A scheduled post's time changes on its page, with schedule_post, or on the calendar.",
  waitingTime: "This post waits for a person: they choose its time when they release it.",
  link: "Give the link as an https address.",
  linkSoon: "That is a lot of links in a minute: wait a moment, then set it again.",
  picture: "One of those pictures is not in the image library: upload_image, or the library, gives an image_id.",
  video: "That video is not in the library, or has not finished uploading: upload_video, or list_videos, gives a video_id.",
  pictureOrVideo: "A post carries pictures or one video, not both: remove the pictures or the video.",
  long: (what: string, max: number) => `Keep ${what} under ${String(max).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} characters.`,
} as const;

export const BACK_TO_DRAFT_SAID = {
  scheduled: "Changing it took it off the schedule. Schedule it again when it is ready.",
  waiting: "Changing it sent the ask back to draft. Ask again when it is ready.",
  failed: "Changing it made it a draft again. Publish it when it is ready.",
} as const;

export const QUEUE_LIMITS = { perDay: 10, total: 70, horizonDays: 60 } as const;

export const POSTING_TIMES_REFUSE = {
  agent: `Posting times are a person's choice: ask a person who can manage ${HEAD.name}.`,
  company: `Only a person who can manage ${HEAD.name} sets the company's posting times.`,
  own: "Only its owner sets the posting times of a person's own account.",
  zone: 'Give the clock as a time zone, such as "Europe/London".',
  times: 'Give times as a list of { day, time }: day monday to sunday, time "HH:MM".',
  step: "Posting times go in five-minute steps, such as 09:00 or 09:05.",
  perDay: `An account takes at most ${QUEUE_LIMITS.perDay} posting times a day.`,
  total: `An account takes at most ${QUEUE_LIMITS.total} posting times in all.`,
  copyWhose: "Posting times are copied to accounts of the same voice: the company's to the company's, yours to yours.",
} as const;

export const QUEUE_REFUSE = {
  noTimes: (label: string) => `${label} has no posting times yet: set them on Social accounts.`,
  noneFree: `It has no free posting time in the next ${QUEUE_LIMITS.horizonDays} days. Add more times on Social accounts, or schedule it yourself.`,
  noShared: `These accounts share no free posting time in the next ${QUEUE_LIMITS.horizonDays} days. Give them the same times, or schedule it yourself.`,
  scheduled: "This post is scheduled already. Take it off the schedule first, or move it.",
  again: "Part of this post went already: publish it again instead.",
  changed: "Someone changed this post a moment ago. Look at it again, then add it to the queue.",
} as const;

export const BEST_HOUR_NONE = {
  few: "Fewer than 10 posts a week old or more with figures.",
  thin: "No hour has 3 posts a week old or more with figures yet.",
  flat: "No hour stands out: the best is less than a quarter above the rest.",
} as const;

export const STANDOUT_REFUSE = {
  manage: `Only a person who can manage ${HEAD.name} changes when authors are told.`,
  times: (min: number, max: number) => `Give a number from ${min} to ${max} times the usual, or 0 to turn it off.`,
  person: "Only a person drafts a follow-up, on the post's page.",
  notFound: "That post is not there.",
  notYours: "It is a person's own post: only they draft its follow-up.",
  none: "This post has not done much better than usual, so there is no follow-up to draft from it.",
} as const;
