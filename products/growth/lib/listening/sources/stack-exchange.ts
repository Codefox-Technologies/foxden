import { gunzipSync, inflateSync } from "node:zlib";
import { SocialError } from "@/lib/social/errors";
import { sourceGet } from "./request";
import { textOfHtml } from "./text";
import { defineSource, type Candidate } from "./types";
import { cursorAfter, windowFor } from "./window";

const api = "https://api.stackexchange.com";
type Result = {
  items?: { question_id: number; title: string; link: string; creation_date: number }[];
  has_more?: boolean;
  quota_remaining?: number;
  backoff?: number;
};

export const stackExchange = defineSource({
  id: "stack_exchange", label: "Stack Overflow",
  covers: "Public question titles on Stack Overflow through the Stack Exchange API. Only the link and matches are kept.",
  cannot: "Answers, comments and other sites. The daily allowance is shared with other readers using this address.",
  terms: { url: "https://stackoverflow.com/legal/api-terms-of-use", read: "2026-12-21" },
  credit: { words: "Stack Exchange", url: "https://stackexchange.com/" },
  needs: "nothing", searches: ["word", "phrase", "domain"], searchesBack: false, sendsToAi: false, linksOnly: true,
  everyMinutes: 60, callsPerRun: 1, callsPerDay: 250, gapMs: 65_000, coverage: "link",
  async read(ctx, terms) {
    const q = terms[0];
    if (!q || !ctx.call()) return { candidates: [], cursors: {} };
    const w = windowFor(q.cursor, +ctx.now - 86400_000);
    const params = new URLSearchParams({ site: "stackoverflow", title: q.term.v, pagesize: "100", sort: "creation", order: "desc",
      fromdate: String(Math.floor(w.from / 1000)), todate: String(Math.floor((w.before ?? +ctx.now) / 1000)) });
    const res = await sourceGet(api + "/2.3/search/advanced?" + params, { now: ctx.now, allow: [api], headers: { "accept-encoding": "gzip" } });
    // The API always compresses. Cap both the wire response and the expanded data.
    const options = { maxOutputLength: 3_000_000 };
    const encoding = res.headers["content-encoding"];
    const bytes = encoding === "gzip" || res.body[0] === 0x1f ? gunzipSync(res.body, options)
      : encoding === "deflate" ? inflateSync(res.body, options) : res.body;
    const result = JSON.parse(Buffer.from(bytes).toString()) as Result;
    let waitUntil: Date | undefined;
    if (result.backoff || result.quota_remaining === 0) {
      const wait = Math.max(result.backoff || 0, result.quota_remaining === 0 ? 3600 : 0);
      waitUntil = new Date(+ctx.now + wait * 1000);
      if (!Array.isArray(result.items)) throw new SocialError("rate_limited", "Stack Exchange asked to wait.", waitUntil);
    }
    if (!Array.isArray(result.items)) throw new Error("Stack Exchange did not return questions.");
    const candidates: Candidate[] = [];
    for (const item of result.items) {
      const when = item.creation_date * 1000;
      if (!Number.isFinite(when) || when < w.from || when > +ctx.now || !Number.isSafeInteger(item.question_id) ||
          !item.link?.startsWith("https://stackoverflow.com/questions/" + item.question_id + "/")) continue;
      candidates.push({ remoteId: String(item.question_id), url: item.link, title: textOfHtml(item.title).text, publishedAt: new Date(when) });
    }
    const times = candidates.map(c => +c.publishedAt!);
    const cursor = cursorAfter(q.cursor, w, { newest: times.length ? Math.max(...times) : null, oldest: times.length ? Math.min(...times) : null },
      !!result.has_more, ms => new Date(ms).toISOString());
    return { candidates, waitUntil, cursors: { [q.key]: cursor } };
  },
});
