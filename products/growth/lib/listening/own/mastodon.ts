import { credentialsOf } from "@/lib/social/accounts";
import { socialRequest, type SocialResponse } from "@/lib/social/http";
import { Unreadable } from "@/lib/social/routes";
import { IDEMPOTENCY_WINDOW_MS, type MastodonCredentials } from "@/lib/social/networks/mastodon.server";
import { fullAcct } from "../identity";
import type { Heard } from "./types";
import { linksOf, NeedsPermission, oldestFirst, postsByRemote, readFailure, sendFailure, textOf, thrownOutcome, type OwnReading } from "./reading";
import { OWN_WORDS } from "./words";

/**
 * It needs `read:notifications`, which older connections lack: such an account is asked to reconnect, and its posts
 * still publish. The status's ActivityPub `uri` is the remote id; the server's own status id rides in the thread root
 * for an answer.
 */

interface Account {
  id: string;
  username: string;
  acct: string;
  display_name?: string;
  url?: string;
}
interface Status {
  id: string;
  uri: string;
  url?: string | null;
  created_at?: string;
  content?: string;
  visibility?: "public" | "unlisted" | "private" | "direct";
  in_reply_to_id?: string | null;
  in_reply_to_account_id?: string | null;
  language?: string | null;
  account: Account;
  mentions?: Array<{ acct?: string; url?: string }>;
  tags?: Array<{ name: string }>;
  replies_count?: number;
  reblogs_count?: number;
  favourites_count?: number;
}
interface Notification {
  id: string;
  type: string;
  status?: Status;
}

export const MASTODON_READ_SCOPE = "read:notifications";

const hostOf = (account: { server: string | null }) => account.server ?? "";

function heardOf(s: Status, account: { id: string; remoteId: string; server: string | null }, postId: string | null): Heard {
  const host = hostOf(account);
  const acct = fullAcct(s.account.acct, host);
  const html = s.content ?? "";
  return {
    kind: s.in_reply_to_account_id === account.remoteId ? "comment" : "addressed",
    accountId: account.id,
    network: "mastodon",
    remoteId: s.uri,
    url: s.url ?? s.uri,
    words: textOf(html) || null,
    lang: s.language ?? null,
    author: { name: s.account.display_name || null, handle: acct, url: s.account.url ?? null, key: `mastodon:${acct}` },
    publishedAt: s.created_at ? new Date(s.created_at) : null,
    reach: { favourites: s.favourites_count ?? 0, boosts: s.reblogs_count ?? 0, replies: s.replies_count ?? 0 },
    links: linksOf(html),
    mentions: (s.mentions ?? []).map((m) => ({ acct: m.acct ? fullAcct(m.acct, host) : null })),
    tags: (s.tags ?? []).map((t) => t.name),
    visibility: s.visibility,
    postId,
    parent: s.in_reply_to_id ? { remote_id: s.in_reply_to_id, url: `https://${host}/web/statuses/${s.in_reply_to_id}` } : null,
    // The server's own id of the status it answers (in_reply_to_id).
    threadRoot: s.id,
  };
}

async function get(host: string, token: string, path: string): Promise<SocialResponse> {
  return socialRequest({ method: "GET", url: `https://${host}${path}`, headers: { authorization: `Bearer ${token}` } });
}

export const scopesOf = (account: Parameters<OwnReading["readable"]>[0]): string[] | null => {
  const kept = credentialsOf<MastodonCredentials & { scopes?: unknown }>(account)?.scopes ?? (account.config as { scopes?: unknown }).scopes;
  return Array.isArray(kept) ? kept.filter((x): x is string => typeof x === "string") : null;
};

/** Each page is the 40 just after the last read (`min_id`), so none is skipped. */
const PAGES = 10;

/** Mastodon ids are numbers too long for a float: compared by length, then as text. */
const byId = (a: string, b: string) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

export const mastodonReader: OwnReading = {
  network: "mastodon",
  readable: (account) => {
    const scopes = scopesOf(account);
    return scopes && !scopes.includes(MASTODON_READ_SCOPE) ? { state: "needs_permission", words: OWN_WORDS.needsPermission } : "ok";
  },
  async read(db, account, cursor) {
    const creds = credentialsOf<MastodonCredentials>(account);
    const host = hostOf(account);
    if (!creds || !host) throw new Unreadable();
    let after = typeof cursor.sinceId === "string" ? cursor.sinceId : null;
    const all: Notification[] = [];
    for (let n = 0; n < PAGES; n++) {
      const res = await get(host, creds.token, `/api/v1/notifications?types[]=mention&limit=40${after ? `&min_id=${encodeURIComponent(after)}` : ""}`);
      // A token without read:notifications: Mastodon answers 403.
      if (res.status === 403) throw new NeedsPermission(OWN_WORDS.needsPermission);
      if (res.status !== 200) throw readFailure(res, "Mastodon");
      const page = res.json<Notification[]>();
      all.push(...page);
      const top = page.map((x) => x.id).sort(byId).at(-1);
      if (top) after = top;
      // The first read starts from the newest page; after it, a short page is the end.
      if (page.length < 40 || !cursor.sinceId) break;
    }
    const statuses = all.filter((x) => x.type === "mention" && x.status && x.status.account.id !== account.remoteId).map((x) => x.status!);
    const posts = await postsByRemote(db, account, statuses.map((st) => st.in_reply_to_id));
    return { heard: oldestFirst(statuses.map((st) => heardOf(st, account, posts.get(st.in_reply_to_id ?? "") ?? null))), cursor: after ? { ...cursor, sinceId: after } : cursor };
  },
  /**
   * The key minted at release is its Idempotency-Key, so the server keeps one status however often it is sent within
   * its hour. Its visibility is the post's it answers, never wider: read at send time and kept in the stage, so a retry
   * sends the same; one not said is unlisted, and a private or direct post is not answered from Growth.
   */
  async reply(_db, account, r, t) {
    try {
      const creds = credentialsOf<MastodonCredentials>(account);
      const host = hostOf(account);
      if (!creds || !host) throw new Unreadable();
      let to = typeof t.stage.inReplyTo === "string" ? t.stage.inReplyTo : t.mention.source === "own" ? t.mention.threadRoot : null;
      let visibility = typeof t.stage.visibility === "string" ? t.stage.visibility : null;
      if (!to) {
        const found = await get(host, creds.token, `/api/v2/search?type=statuses&resolve=true&limit=1&q=${encodeURIComponent(t.mention.remoteId)}`);
        if (found.status !== 200) return sendFailure(found, "Mastodon");
        const st = found.json<{ statuses: Status[] }>().statuses[0];
        if (!st) return { kind: "not_found", detail: "Mastodon no longer has the post this answers." };
        to = st.id;
        visibility = st.visibility ?? "unknown";
        await t.saveStage({ ...t.stage, inReplyTo: to, visibility, visibilityFrom: "search" });
      } else if (!visibility) {
        const read = await get(host, creds.token, `/api/v1/statuses/${encodeURIComponent(to)}`);
        if (read.status === 404) return { kind: "not_found", detail: "Mastodon no longer has the post this answers." };
        if (read.status !== 200) return sendFailure(read, "Mastodon");
        visibility = read.json<Status>().visibility ?? "unknown";
        await t.saveStage({ ...t.stage, inReplyTo: to, visibility, visibilityFrom: "status" });
      }
      if (visibility === "private" || visibility === "direct") return { kind: "refused", detail: "This post is not public on Mastodon: answer it there." };
      const res = await socialRequest({
        method: "POST",
        url: `https://${host}/api/v1/statuses`,
        headers: { authorization: `Bearer ${creds.token}`, "content-type": "application/json", "idempotency-key": t.key },
        body: JSON.stringify({ status: r.text, in_reply_to_id: to, visibility: visibility === "public" ? "public" : "unlisted" }),
      });
      if (res.status !== 200) return sendFailure(res, "Mastodon");
      const st = res.json<{ id: string; uri?: string; url?: string; created_at?: string }>();
      return { kind: "published", remoteId: st.uri ?? st.id, url: st.url ?? st.uri ?? `https://${host}/`, at: st.created_at ? new Date(st.created_at) : new Date() };
    } catch (err) {
      return thrownOutcome(err);
    }
  },
  /** Within the server's hour the same key is the same status; after it, nobody can tell. */
  async find(_db, _account, t) {
    return Date.now() - t.firstAttemptAt.getTime() < IDEMPOTENCY_WINDOW_MS ? "absent" : "cannot_tell";
  },
  async again(db, account, remoteId) {
    const creds = credentialsOf<MastodonCredentials>(account);
    const host = hostOf(account);
    if (!creds || !host) return null;
    // The remote id is the ActivityPub uri; the server's own id is found by searching it.
    const res = await get(host, creds.token, `/api/v2/search?type=statuses&resolve=true&limit=1&q=${encodeURIComponent(remoteId)}`);
    if (res.status === 404) return null;
    if (res.status !== 200) throw readFailure(res, "Mastodon");
    const s = res.json<{ statuses: Status[] }>().statuses[0];
    if (!s) return null;
    const posts = await postsByRemote(db, account, [s.in_reply_to_id]);
    return heardOf(s, account, posts.get(s.in_reply_to_id ?? "") ?? null);
  },
};
