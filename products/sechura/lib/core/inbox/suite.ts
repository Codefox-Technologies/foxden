import { sql } from "drizzle-orm";
import { LIST_MAX } from "@codefox/shared/notifications/inbox.ts";
import { drizzleRunner } from "@codefox/shared/notifications/inbox-drizzle.ts";
import type { InboxReader } from "@codefox/shared/notifications/inbox-http.ts";
import { actorFromPrincipal, principalRowFrom, teamIdsOf, type Actor } from "@/lib/access/actor";
import { admittedByFeed } from "@/lib/access/feed";
import { getDb } from "@/lib/db/client";
import { one, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { mailConfigured } from "@/lib/email/transport";
import { isUuid } from "@/lib/ids";
import { ON_OFF } from "@codefox/shared/notifications/email.ts";
import { DIGEST_HOUR, digestHour, digestPreference, setDigestHour, setDigestPreference } from "../digest/digest";
import { followsWhen, NOTIFICATION_KINDS, wantsNotice, type NotificationKindKey } from "../preferences/keys";
import { notificationPrefsOf, setPreference } from "../preferences/store";
import { listInbox, setInboxState, unreadCount } from "./inbox";
import { changeNotices, setChangesSeen } from "./changes";
import { changeWords, KIND_WORDS, noticeWords } from "./words";

const FOLLOWS = [
  { event: "commented", label: "Follow records you write an update on", hint: "You then hear about its updates and status changes." },
  { event: "created", label: "Follow records you create", hint: undefined },
  { event: "assigned", label: "Follow records you are put on", hint: undefined },
] as const;

// Admin names the linked product user. Resolve their current access again for each operation.
export async function recipient(tx: Tx, id: string, write = false): Promise<Actor | null> {
  if (!isUuid(id)) return null;
  const row = await one<Record<string, unknown>>(tx, sql`
    SELECT * FROM principal WHERE id = ${id} AND kind IN ('member','guest') AND deactivated_at IS NULL
    ${write ? sql`FOR UPDATE` : sql``}`);
  if (!row) return null;
  const person = principalRowFrom(row);
  if (!(await admittedByFeed(id, person.kind))) return null;
  return actorFromPrincipal(person, await teamIdsOf(tx, id));
}

function changeState(id: string, action: "read" | "archive", ids?: readonly string[]) {
  return withCommandTx(async (tx) => {
    const actor = await recipient(tx, id, true);
    if (!actor) return 0;
    return (await setInboxState(tx, actor, action, ids ? { ids: [...ids] } : { state: "all" })) + (await setChangesSeen(tx, actor, action, ids));
  });
}

// Keep the existing per-event receipts, reversible archives and scheduled digests.
// The same access predicate guards list, count and updates before pagination.
const inbox: InboxReader = {
  list: (_, id, opts = {}) => withReadSnapshot(async (tx) => {
    const actor = await recipient(tx, id);
    if (!actor) return [];
    const { items, nextBefore } = await listInbox(tx, actor, {
      state: opts.unreadOnly ? "unread" : "all", before: opts.before?.id, beforeAt: opts.before?.createdAt,
      limit: Math.min(LIST_MAX, Math.trunc(opts.limit ?? 50)),
    });
    const entries = items.map((item) => ({
      id: item.id, app: null, topic: item.kind, title: `${item.displayId} ${item.title}`.trim(),
      body: noticeWords(item), actorName: item.actorName, href: item.href,
      tone: null, count: 1, createdAt: item.createdAt.toISOString(), readAt: item.readAt?.toISOString() ?? null,
    }));
    // Waiting change sets, by date among the rest: only those this page's dates cover, so the last entry is one the next page can start from.
    const oldest = nextBefore ? entries.at(-1)!.createdAt : "";
    const changes = (await changeNotices(tx, actor)).filter((c) => !opts.unreadOnly || !c.read).map((c) => ({
      id: c.id, app: null, topic: "approval", title: c.summary, body: changeWords(c.proposer), actorName: c.proposer, href: `/settings/changes#proposal-${c.id}`,
      tone: null, count: 1, createdAt: c.at.toISOString(), readAt: c.read ? c.at.toISOString() : null,
    })).filter((c) => c.createdAt > oldest && (!opts.before || c.createdAt < opts.before.createdAt));
    return [...entries, ...changes].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }),
  unread: (_, id) => withReadSnapshot(async (tx) => {
    const actor = await recipient(tx, id);
    return actor ? (await unreadCount(tx, actor)) + (await changeNotices(tx, actor)).filter((c) => !c.read).length : 0;
  }),
  markRead: (_, id, ids) => changeState(id, "read", ids),
  clear: (_, id, ids) => changeState(id, "archive", ids),
  preferences: (_, id, opts) => withReadSnapshot(async (tx) => {
    if (!(await recipient(tx, id))) return { mail: false, topics: [] };
    const prefs = await notificationPrefsOf(tx, id);
    const frequency = await digestPreference(tx, id);
    const hour = await digestHour(tx, id);
    return {
      mail: mailConfigured(), settingsHref: opts?.settingsHref,
      // No digest at all is every topic off by email, so how often it comes is asked only of somebody who gets one.
      digest: frequency === "off" ? null : { value: frequency, options: [{ value: "daily", label: "Daily" }, { value: "weekly", label: "Weekly" }] },
      topics: NOTIFICATION_KINDS.map((kind) => ({
        id: kind, label: KIND_WORDS[kind].title, hint: KIND_WORDS[kind].hint,
        offers: ["digest", "off"] as const, standard: "digest" as const,
        // A reminder somebody set themselves always reaches their bell (`wantsNotice`), so there is no switch to offer.
        ...(kind === "reminder" ? {} : { inbox: wantsNotice(prefs, kind, "inbox") }),
        email: frequency !== "off" && wantsNotice(prefs, kind, "email") ? "digest" as const : "off" as const,
        own: !!prefs?.kinds?.[kind],
      })),
      extras: [
        ...FOLLOWS.map(({ event, label, hint }) => ({ id: `follow-${event}`, label, hint, value: followsWhen(prefs, event) ? "on" : "off", options: ON_OFF })),
        // Only somebody who moved their digest off the usual hour sees it, to move it back.
        ...(hour !== null && hour !== DIGEST_HOUR && frequency !== "off" ? [{ id: "hour", label: "Your digest's hour", value: String(hour), options: [DIGEST_HOUR, hour].map((h) => ({ value: String(h), label: `${String(h).padStart(2, "0")}:00` })) }] : []),
      ],
    };
  }),
  applyPreferences: (_, id, change) => withCommandTx(async (tx) => {
    const actor = await recipient(tx, id, true);
    if (!actor) return;
    const prefs = await notificationPrefsOf(tx, id);
    const kinds = { ...prefs?.kinds };
    const set = (kind: NotificationKindKey, to: { inbox?: boolean; email?: boolean }) => void (kinds[kind] = { ...kinds[kind], ...to });
    if (change.digest) await setDigestPreference(tx, actor, change.digest);
    else if (Object.values(change.email).includes("digest") && (await digestPreference(tx, id)) === "off") {
      // The first topic back by email starts the digest again, with that topic and no other.
      for (const kind of NOTIFICATION_KINDS) set(kind, { email: false });
      await setDigestPreference(tx, actor, "daily");
    }
    for (const kind of NOTIFICATION_KINDS) {
      if (kind in change.email) set(kind, { email: change.email[kind] === "digest" });
      if (kind in change.inbox) set(kind, { inbox: change.inbox[kind] });
    }
    const follow = { ...prefs?.follow };
    for (const { event } of FOLLOWS) if (change.extras?.[`follow-${event}`]) follow[event] = change.extras[`follow-${event}`] === "on";
    if (change.extras?.hour) await setDigestHour(tx, actor, Number(change.extras.hour));
    await setPreference(tx, actor, "notifications", { ...prefs, ...(Object.keys(kinds).length ? { kinds } : {}), ...(Object.keys(follow).length ? { follow } : {}) });
  }),
};

export const suiteInbox = { inbox, conn: () => drizzleRunner(getDb()) };
