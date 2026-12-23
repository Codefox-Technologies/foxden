import { credentialsOf } from "@/lib/social/accounts";
import { socialRequest, type SocialResponse } from "@/lib/social/http";
import { Unreadable } from "@/lib/social/routes";
import { LINKEDIN_HOSTS, LINKEDIN_VERSION, type LinkedInCredentials } from "@/lib/social/networks/linkedin.server";
import type { Heard, ReplyCtx } from "./types";
import { byWords, FIND_PAGES, oldestFirst, postsByRemote, readFailure, sendFailure, thrownOutcome, type OwnReading, type Said } from "./reading";
import { OWN_WORDS } from "./words";

/**
 * LinkedIn keeps a comment's words for apps 48 hours and the commenter's name 24 hours (its data storage
 * requirements), so each item says so to intake. A personal profile is never read: LinkedIn closed that permission to
 * new apps.
 */

const API = "https://api.linkedin.com/rest";
export const LINKEDIN_KEEP = { words: 48, name: 24 } as const;
/** LinkedIn keeps notifications 60 days. */
const FIRST_LOOK_MS = 24 * 3_600_000;
const SCOPES = ["r_organization_social_feed", "r_organization_social"];
const PAGE = 50;
const PAGES = 20;
const KEPT_MS = 59 * 86_400_000;

interface Notice {
  action: "COMMENT" | "SHARE_MENTION" | string;
  sourcePost?: string;
  generatedActivity?: string;
  lastModifiedAt?: number;
}
interface Comment {
  id?: string;
  commentUrn?: string;
  actor?: string;
  "actor~"?: { localizedFirstName?: string; localizedLastName?: string; vanityName?: string };
  message?: { text?: string };
  created?: { time?: number };
  object?: string;
  parentComment?: string;
  likesSummary?: { totalLikes?: number };
}
interface Post {
  id: string;
  author?: string;
  commentary?: string;
  createdAt?: number;
}

const rest = (token: string) => ({ authorization: `Bearer ${token}`, "linkedin-version": LINKEDIN_VERSION, "x-restli-protocol-version": "2.0.0" });
const get = (token: string, path: string) => socialRequest({ method: "GET", url: `${API}${path}`, headers: rest(token), allow: LINKEDIN_HOSTS });
const postLink = (urn: string) => `https://www.linkedin.com/feed/update/${urn}/`;
const commentIdOf = (urn: string) => /,(\d+)\)$/.exec(urn)?.[1] ?? null;
const postOfComment = (urn: string) => /^urn:li:comment:\((urn:li:[a-z]+:\d+),\d+\)$/.exec(urn)?.[1] ?? null;
/**
 * LinkedIn nests comments one level deep, so an answer to a reply goes under the top-level comment that reply hangs
 * from.
 */
const answerUnder = (t: Pick<ReplyCtx, "mention">): string => {
  const parent = t.mention.parent?.remote_id;
  return t.mention.remoteId.startsWith("urn:li:comment:") && parent?.startsWith("urn:li:comment:") ? parent : t.mention.remoteId;
};
const nameOf = (c: Comment) => [c["actor~"]?.localizedFirstName, c["actor~"]?.localizedLastName].filter(Boolean).join(" ") || null;

async function okJson<T>(res: SocialResponse): Promise<T> {
  if (res.status !== 200) throw readFailure(res, "LinkedIn");
  return res.json<T>();
}

function heardOfComment(c: Comment, urn: string, post: string, accountId: string, org: string, postId: string | null): Heard | null {
  if (c.actor === org) return null;
  return {
    kind: "comment",
    accountId,
    network: "linkedin",
    remoteId: urn,
    url: `${postLink(post)}?commentUrn=${encodeURIComponent(urn)}`,
    words: c.message?.text ?? null,
    author: { name: nameOf(c), handle: null, url: c["actor~"]?.vanityName ? `https://www.linkedin.com/in/${c["actor~"].vanityName}` : null, key: c.actor ? `linkedin:${c.actor}` : null },
    publishedAt: c.created?.time ? new Date(c.created.time) : null,
    reach: { likes: c.likesSummary?.totalLikes ?? 0 },
    keepHours: LINKEDIN_KEEP.words,
    nameHours: LINKEDIN_KEEP.name,
    postId,
    parent: { remote_id: c.parentComment ?? post, url: postLink(post) },
    threadRoot: post,
  };
}

async function readComment(token: string, urn: string): Promise<Comment | null> {
  const post = postOfComment(urn);
  const id = commentIdOf(urn);
  if (!post || !id) return null;
  const res = await get(token, `/socialActions/${encodeURIComponent(post)}/comments/${id}?projection=(actor~(localizedFirstName,localizedLastName,vanityName),message,created,object,parentComment,likesSummary,actor)`);
  if (res.status === 404) return null;
  return okJson<Comment>(res);
}

export const linkedinReader: OwnReading = {
  network: "linkedin",
  readable: (account) => {
    if (account.kind !== "page") return { state: "cannot_read", words: OWN_WORDS.linkedinProfile };
    const scope = credentialsOf<LinkedInCredentials>(account)?.scope ?? "";
    return SCOPES.some((s) => scope.split(/[ ,]+/).includes(s)) ? "ok" : { state: "needs_permission", words: OWN_WORDS.needsPermission };
  },
  async read(db, account, cursor) {
    const creds = credentialsOf<LinkedInCredentials>(account);
    if (!creds) throw new Unreadable();
    const now = Date.now();
    // From the last notification read, every page of the range: none is skipped.
    const start = Math.max(typeof cursor.end === "number" ? cursor.end : now - FIRST_LOOK_MS, now - KEPT_MS);
    const org = account.remoteId;
    const notices: Notice[] = [];
    for (let page = 0; page < PAGES; page++) {
      const got = (
        await okJson<{ elements?: Notice[] }>(
          await get(creds.accessToken, `/organizationalEntityNotifications?q=criteria&actions=List(COMMENT,SHARE_MENTION)&organizationalEntity=${encodeURIComponent(org)}&timeRange=(start:${start},end:${now})&start=${page * PAGE}&count=${PAGE}`),
        )
      ).elements ?? [];
      notices.push(...got);
      if (got.length < PAGE) break;
    }
    const heard: Heard[] = [];
    const posts = await postsByRemote(db, account, notices.map((n) => n.sourcePost));
    for (const n of notices) {
      if (n.action === "COMMENT" && n.generatedActivity) {
        const c = await readComment(creds.accessToken, n.generatedActivity);
        const post = postOfComment(n.generatedActivity) ?? n.sourcePost ?? "";
        const h = c ? heardOfComment(c, n.generatedActivity, post, account.id, org, posts.get(n.sourcePost ?? "") ?? null) : null;
        if (h) heard.push(h);
      } else if (n.action === "SHARE_MENTION" && n.sourcePost) {
        const res = await get(creds.accessToken, `/posts/${encodeURIComponent(n.sourcePost)}`);
        if (res.status === 404) continue;
        const p = await okJson<Post>(res);
        if (p.author === org) continue;
        heard.push({
          kind: "addressed",
          accountId: account.id,
          network: "linkedin",
          remoteId: p.id,
          url: postLink(p.id),
          words: p.commentary ?? null,
          author: { name: null, handle: null, url: null, key: p.author ? `linkedin:${p.author}` : null },
          publishedAt: p.createdAt ? new Date(p.createdAt) : null,
          keepHours: LINKEDIN_KEEP.words,
          nameHours: LINKEDIN_KEEP.name,
          postId: null,
          parent: null,
          threadRoot: p.id,
        });
      }
    }
    const last = Math.max(0, ...notices.map((n) => n.lastModifiedAt ?? 0));
    return { heard: oldestFirst(heard), cursor: last ? { ...cursor, end: last + 1 } : cursor };
  },
  /**
   * LinkedIn has no key for an answer, so one in doubt is found by its exact words. Its API terms forbid automating
   * posting: a person let this one go.
   */
  async reply(_db, account, r, t) {
    try {
      const creds = credentialsOf<LinkedInCredentials>(account);
      if (!creds) throw new Unreadable();
      const on = answerUnder(t);
      const post = on.startsWith("urn:li:comment:") ? postOfComment(on) : on;
      if (!post) return { kind: "refused", detail: "LinkedIn's comment could not be read as one." };
      const res = await socialRequest({
        method: "POST",
        url: `${API}/socialActions/${encodeURIComponent(on)}/comments`,
        headers: { ...rest(creds.accessToken), "content-type": "application/json" },
        body: JSON.stringify({ actor: account.remoteId, object: post, message: { text: r.text }, ...(on !== post ? { parentComment: on } : {}) }),
        allow: LINKEDIN_HOSTS,
      });
      if (res.status !== 200 && res.status !== 201) return sendFailure(res, "LinkedIn");
      const c = (() => {
        try {
          return res.json<Comment>();
        } catch {
          return {} as Comment;
        }
      })();
      const urn = c.commentUrn ?? res.headers["x-restli-id"] ?? on;
      return { kind: "published", remoteId: urn, url: `${postLink(post)}?commentUrn=${encodeURIComponent(urn)}`, at: c.created?.time ? new Date(c.created.time) : new Date() };
    } catch (err) {
      return thrownOutcome(err);
    }
  },
  /**
   * LinkedIn does not say in what order it lists comments, so every page is read to the end; past the page limit with
   * no match, nobody can tell.
   */
  async find(db, account, t) {
    const creds = credentialsOf<LinkedInCredentials>(account);
    if (!creds) return "cannot_tell";
    const on = answerUnder(t);
    const post = on.startsWith("urn:li:comment:") ? postOfComment(on) : on;
    const said: Said[] = [];
    for (let n = 0; n < FIND_PAGES; n++) {
      const res = await get(creds.accessToken, `/socialActions/${encodeURIComponent(on)}/comments?start=${n * PAGE}&count=${PAGE}`);
      if (res.status !== 200) return "cannot_tell";
      const page = res.json<{ elements?: Comment[] }>().elements ?? [];
      for (const c of page) {
        const urn = c.commentUrn ?? on;
        said.push({ remoteId: urn, mine: c.actor === account.remoteId, text: c.message?.text, at: c.created?.time, url: `${postLink(post ?? on)}?commentUrn=${encodeURIComponent(urn)}` });
      }
      if (page.length < PAGE) return byWords(db, t, said, true);
    }
    return byWords(db, t, said, false);
  },
  async again(db, account, remoteId) {
    const creds = credentialsOf<LinkedInCredentials>(account);
    if (!creds) return null;
    if (!remoteId.startsWith("urn:li:comment:")) {
      const res = await get(creds.accessToken, `/posts/${encodeURIComponent(remoteId)}`);
      if (res.status === 404) return null;
      const p = await okJson<Post>(res);
      return { kind: "addressed", accountId: account.id, network: "linkedin", remoteId: p.id, url: postLink(p.id), words: p.commentary ?? null, author: { name: null, handle: null, url: null, key: p.author ? `linkedin:${p.author}` : null }, publishedAt: p.createdAt ? new Date(p.createdAt) : null, keepHours: LINKEDIN_KEEP.words, nameHours: LINKEDIN_KEEP.name, postId: null, parent: null, threadRoot: p.id };
    }
    const c = await readComment(creds.accessToken, remoteId);
    const post = postOfComment(remoteId);
    if (!c || !post) return null;
    const posts = await postsByRemote(db, account, [post]);
    return heardOfComment(c, remoteId, post, account.id, account.remoteId, posts.get(post) ?? null);
  },
};
