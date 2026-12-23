import type { Heard } from "./types";
import { graph, graphAll, graphNext, graphSend, LOOK_BACK_MS, tokenOf, unix } from "./meta";
import { byWords, FIND_PAGES, oldestFirst, postsByRemote, searchFrom, thrownOutcome, type OwnReading, type Said } from "./reading";

interface FbComment {
  id: string;
  from?: { id: string; name?: string };
  message?: string;
  created_time?: string;
  parent?: { id: string };
  permalink_url?: string;
  like_count?: number;
}
interface FbList {
  data: FbComment[];
  paging?: { next?: string };
}
interface FbPost {
  id: string;
  permalink_url?: string;
  message?: string;
  from?: { id: string; name?: string };
  created_time?: string;
}

export const facebookReader: OwnReading = {
  network: "facebook",
  readable: () => "ok",
  async read(db, account, cursor) {
    const token = tokenOf(account);
    const now = Date.now();
    const since = typeof cursor.since === "number" ? cursor.since : unix(now - LOOK_BACK_MS);
    const page = account.remoteId;
    const recent = await graphAll<FbPost>(`/${page}/published_posts?since=${unix(now - LOOK_BACK_MS)}&fields=id,permalink_url&limit=25`, token);
    const posts = await postsByRemote(db, account, recent.map((p) => p.id));
    const heard: Heard[] = [];
    let newest = since;
    for (const p of recent) {
      const comments = await graphAll<FbComment>(`/${p.id}/comments?filter=stream&order=reverse_chronological&since=${since}&fields=id,from,message,created_time,parent,permalink_url,like_count&limit=50`, token);
      for (const c of comments) {
        const at = c.created_time ? Date.parse(c.created_time) : now;
        newest = Math.max(newest, unix(at));
        if (c.from?.id === page) continue;
        heard.push({
          kind: "comment",
          accountId: account.id,
          network: "facebook",
          remoteId: c.id,
          url: c.permalink_url ?? p.permalink_url ?? `https://www.facebook.com/${c.id}`,
          words: c.message ?? null,
          author: c.from ? { name: c.from.name ?? null, handle: null, url: null, key: `facebook:${c.from.id}` } : null,
          publishedAt: new Date(at),
          reach: { likes: c.like_count ?? 0 },
          postId: posts.get(p.id) ?? null,
          parent: { remote_id: c.parent?.id ?? p.id, url: p.permalink_url ?? `https://www.facebook.com/${p.id}` },
          threadRoot: p.id,
        });
      }
    }
    const tagged = await graphAll<FbPost>(`/${page}/tagged?since=${since}&fields=id,message,from,created_time,permalink_url&limit=25`, token);
    for (const t of tagged) {
      const at = t.created_time ? Date.parse(t.created_time) : now;
      newest = Math.max(newest, unix(at));
      if (t.from?.id === page) continue;
      heard.push({ kind: "addressed", accountId: account.id, network: "facebook", remoteId: t.id, url: t.permalink_url ?? `https://www.facebook.com/${t.id}`, words: t.message ?? null, author: t.from ? { name: t.from.name ?? null, handle: null, url: null, key: `facebook:${t.from.id}` } : null, publishedAt: new Date(at), postId: null, parent: null, threadRoot: t.id });
    }
    return { heard: oldestFirst(heard), cursor: { ...cursor, since: newest } };
  },
  /** Needs pages_manage_engagement. */
  async reply(_db, account, r, t) {
    try {
      const token = tokenOf(account);
      const sent = await graphSend(`/${encodeURIComponent(t.mention.remoteId)}/comments`, token, r.text);
      if ("kind" in sent) return sent;
      return { kind: "published", remoteId: sent.id, url: `https://www.facebook.com/${sent.id}`, at: new Date() };
    } catch (err) {
      return thrownOutcome(err);
    }
  },
  /**
   * Asked newest first until a page goes back past the first attempt or the list ends. Past the page limit with no
   * match, nobody can tell.
   */
  async find(db, account, t) {
    try {
      const token = tokenOf(account);
      const from = searchFrom(t);
      const said: Said[] = [];
      let page = await graph<FbList>(`/${encodeURIComponent(t.mention.remoteId)}/comments?filter=stream&order=reverse_chronological&since=${unix(from)}&fields=id,from,message,created_time,permalink_url&limit=50`, token);
      for (let n = 1; ; n++) {
        said.push(...page.data.map((c) => ({ remoteId: c.id, mine: c.from?.id === account.remoteId, text: c.message, at: c.created_time, url: c.permalink_url ?? `https://www.facebook.com/${c.id}` })));
        const pastIt = page.data.some((c) => !!c.created_time && Date.parse(c.created_time) < from);
        const next = page.paging?.next;
        if (pastIt || !next || !page.data.length) return byWords(db, t, said, true);
        if (n >= FIND_PAGES) return byWords(db, t, said, false);
        page = await graphNext<FbList>(next);
      }
    } catch {
      return "cannot_tell";
    }
  },
};

