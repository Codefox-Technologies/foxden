import type { Heard } from "./types";
import { graph, graphAll, graphNext, graphSend, LOOK_BACK_MS, tokenOf } from "./meta";
import { byWords, FIND_PAGES, oldestFirst, postsByRemote, thrownOutcome, type OwnReading, type Said } from "./reading";

interface IgComment {
  id: string;
  text?: string;
  timestamp?: string;
  username?: string;
  from?: { id: string; username?: string };
  like_count?: number;
  replies?: { data: IgComment[] };
}
interface IgList {
  data: IgComment[];
  paging?: { next?: string };
}

export const instagramReader: OwnReading = {
  network: "instagram",
  readable: () => "ok",
  async read(db, account, cursor) {
    const token = tokenOf(account);
    const now = Date.now();
    const since = typeof cursor.since === "string" ? Date.parse(cursor.since) : now - LOOK_BACK_MS;
    const own = account.handle.replace(/^@/, "").toLowerCase();
    const media = (await graphAll<{ id: string; permalink?: string; timestamp?: string }>(`/${account.remoteId}/media?fields=id,permalink,timestamp&limit=25`, token)).filter((m) => !m.timestamp || Date.parse(m.timestamp) >= now - LOOK_BACK_MS);
    const posts = await postsByRemote(db, account, media.map((m) => m.id));
    const heard: Heard[] = [];
    let newest = since;
    const take = (c: IgComment, m: { id: string; permalink?: string }, parent: string) => {
      const at = c.timestamp ? Date.parse(c.timestamp) : now;
      if (at <= since) return;
      newest = Math.max(newest, at);
      const who = (c.from?.username ?? c.username ?? "").toLowerCase();
      if (who && who === own) return;
      heard.push({
        kind: "comment",
        accountId: account.id,
        network: "instagram",
        remoteId: c.id,
        url: m.permalink ?? `https://www.instagram.com/`,
        words: c.text ?? null,
        author: who ? { name: null, handle: who, url: `https://www.instagram.com/${who}/`, key: `instagram:${c.from?.id ?? who}` } : null,
        publishedAt: new Date(at),
        reach: { likes: c.like_count ?? 0 },
        postId: posts.get(m.id) ?? null,
        parent: { remote_id: parent, url: m.permalink ?? "https://www.instagram.com/" },
        // Instagram answers a top-level comment only: an answer to a reply goes under its top-level comment.
        threadRoot: parent === m.id ? c.id : parent,
      });
    };
    for (const m of media) {
      // Every page, whatever order Instagram answers in: each comment is judged by its own time against the cursor.
      const comments = await graphAll<IgComment>(`/${m.id}/comments?fields=id,text,timestamp,username,from,like_count,replies{id,text,timestamp,username,from,like_count}&limit=50`, token);
      for (const c of comments) {
        take(c, m, m.id);
        for (const r of c.replies?.data ?? []) take(r, m, c.id);
      }
    }
    return { heard: oldestFirst(heard), cursor: { ...cursor, since: new Date(newest).toISOString() } };
  },
  /** Instagram answers top-level comments only; never a hidden one. */
  async reply(_db, account, r, t) {
    try {
      const token = tokenOf(account);
      const to = t.mention.threadRoot ?? t.mention.remoteId;
      const sent = await graphSend(`/${encodeURIComponent(to)}/replies`, token, r.text);
      if ("kind" in sent) return sent;
      return { kind: "published", remoteId: sent.id, url: t.mention.url, at: new Date() };
    } catch (err) {
      return thrownOutcome(err);
    }
  },
  /**
   * Instagram's replies list takes no order and no time, so every page is read to the end; past the page limit with no
   * match, nobody can tell.
   */
  async find(db, account, t) {
    try {
      const token = tokenOf(account);
      const to = t.mention.threadRoot ?? t.mention.remoteId;
      const own = account.handle.replace(/^@/, "").toLowerCase();
      const said: Said[] = [];
      let page = await graph<IgList>(`/${encodeURIComponent(to)}/replies?fields=id,text,timestamp,username,from&limit=50`, token);
      for (let n = 1; ; n++) {
        said.push(...page.data.map((c) => ({ remoteId: c.id, mine: (c.from?.username ?? c.username ?? "").toLowerCase() === own, text: c.text, at: c.timestamp, url: t.mention.url })));
        const next = page.paging?.next;
        if (!next || !page.data.length) return byWords(db, t, said, true);
        if (n >= FIND_PAGES) return byWords(db, t, said, false);
        page = await graphNext<IgList>(next);
      }
    } catch {
      return "cannot_tell";
    }
  },
};
