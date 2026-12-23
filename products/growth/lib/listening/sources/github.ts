import { eq } from "drizzle-orm";
import { z } from "zod";
import { listeningSources } from "@/lib/db/schema";
import { kindOfStatus, SocialError } from "@/lib/social/errors";
import { socialRequest } from "@/lib/social/http";
import { openSourceSecrets } from "./box";
import { capWait, retryAt } from "./request";
import { defineSource, type Candidate, type Cursor } from "./types";
import { failedCursor, windowFor } from "./window";

const API = "https://api.github.com";
const SETUP = "Save a GitHub access token to search public issues and discussions.";
const SEARCH = `query($issues: String!, $discussions: String!, $issueAfter: String, $discussionAfter: String,
                     $readIssues: Boolean!, $readDiscussions: Boolean!) {
  issues: search(type: ISSUE, query: $issues, first: 20, after: $issueAfter) @include(if: $readIssues) {
    pageInfo { hasNextPage endCursor }
    nodes { __typename ... on Issue { id title bodyText url createdAt repository { isPrivate } } }
  }
  discussions: search(type: DISCUSSION, query: $discussions, first: 20, after: $discussionAfter) @include(if: $readDiscussions) {
    pageInfo { hasNextPage endCursor }
    nodes { __typename ... on Discussion { id title bodyText url createdAt repository { isPrivate } } }
  }
}`;

function keyOf(box: string | null) {
  try {
    const key = openSourceSecrets<{ key: unknown }>("github", box)?.key;
    return typeof key === "string" && /^[!-~]+$/.test(key) ? key : null;
  } catch {
    return null;
  }
}

const node = z.object({
  __typename: z.enum(["Issue", "Discussion"]),
  id: z.string().min(1).max(256),
  title: z.string(),
  bodyText: z.string(),
  url: z.string().regex(/^https:\/\/github\.com\/[a-zA-Z0-9-]+\/(?!\.{1,2}\/)[\w.-]+\/(issues|discussions)\/[1-9]\d*$/),
  createdAt: z.string().datetime(),
  repository: z.object({ isPrivate: z.literal(false) }),
});
const page = z.object({
  nodes: z.array(z.unknown()).max(20),
  pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullish() }),
});

function readPage(raw: unknown, type: "Issue" | "Discussion", from: number, until: number, candidates: Candidate[]) {
  const parsed = page.safeParse(raw);
  if (!parsed.success) throw new SocialError("transient", "GitHub returned an incomplete search page.");
  const { nodes, pageInfo } = parsed.data;
  for (const value of nodes) {
    const result = node.safeParse(value);
    if (!result.success) continue;
    const n = result.data;
    if (n.__typename !== type || n.url.split("/")[5] !== (type === "Issue" ? "issues" : "discussions")) continue;
    const publishedAt = new Date(n.createdAt);
    if (publishedAt.getTime() < from || publishedAt.getTime() > until) continue;
    candidates.push({ remoteId: n.id, url: n.url, title: n.title, words: n.bodyText, publishedAt });
  }
  if (!pageInfo.hasNextPage) return null;
  if (!pageInfo.endCursor) throw new SocialError("transient", "GitHub omitted the next page.");
  return pageInfo.endCursor;
}

const stamp = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

export const github = defineSource({
  id: "github",
  label: "GitHub",
  covers: "Titles and text of new public GitHub issues and discussions. Only links and match details are kept.",
  cannot: "Excludes private repositories, pull requests, comments and replies. Busy searches can reach GitHub's result limit.",
  terms: { url: "https://docs.github.com/en/site-policy/github-terms/github-terms-of-service", read: "2026-12-21" },
  needs: "setup", showMissingWhenOff: true,
  editor: "key",
  setupProblem: (_, row) => keyOf(row.credentialBox) ? null : SETUP,
  everyMinutes: 60,
  callsPerRun: 8,
  searches: ["word", "phrase", "domain"],
  searchesBack: false,
  coverage: "link",
  linksOnly: true,
  sendsToAi: false,
  async read(ctx, terms) {
    const candidates: Candidate[] = [];
    const cursors: Record<string, Cursor> = {};
    let asked = 0;
    let failed = 0;
    let waitUntil: Date | undefined;
    const failure = "GitHub could not complete the search.";
    for (const { key, term, cursor } of terms) {
      if (!github.searches.includes(term.t)) continue;
      const phrase = term.v.replace(/["\\\s]+/g, " ").trim();
      if (!phrase) continue;
      if (!ctx.call()) break;
      asked++;
      const [row] = await ctx.db.select({ box: listeningSources.credentialBox }).from(listeningSources).where(eq(listeningSources.id, "github"));
      const token = keyOf(row?.box ?? null);
      if (!token) throw new SocialError("refused", SETUP);

      // Freeze the time range while paging. A null cursor marks a finished side of the search.
      const from = Number(cursor?.from ?? windowFor(cursor, ctx.now.getTime() - 86_400_000).from);
      const until = Number(cursor?.until ?? ctx.now.getTime());
      const query = `"${phrase}" is:public in:title,body created:${stamp(from)}..${stamp(until)} sort:created-desc`;
      const readIssues = cursor?.issueAfter !== null;
      const readDiscussions = cursor?.discussionAfter !== null;
      const variables = {
        issues: `${query} is:issue`, discussions: query, readIssues, readDiscussions,
        issueAfter: cursor?.issueAfter, discussionAfter: cursor?.discussionAfter,
      };
      const res = await socialRequest({
        method: "POST", url: `${API}/graphql`, allow: [API],
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ query: SEARCH, variables }),
        maxBytes: 4_000_000,
      });
      const { status, headers } = res;
      const exhausted = headers["x-ratelimit-remaining"] === "0";
      const body = status === 200 ? res.json<{ data?: Record<string, unknown>; errors?: { type?: string }[] }>() : null;
      if (body?.errors != null && !Array.isArray(body.errors)) throw new SocialError("transient", "GitHub returned an invalid answer.");
      const reset = Number(headers["x-ratelimit-reset"]) * 1000;
      const wait = retryAt(headers, ctx.now);
      const resume = reset > wait.getTime() ? capWait(new Date(reset), ctx.now) : wait;
      if (status === 429 || (status !== 200 && (exhausted || headers["retry-after"])) ||
          (body?.errors?.length && (exhausted || body.errors.some(e => e?.type === "RATE_LIMITED")))) {
        if (!Object.keys(cursors).length) throw new SocialError("rate_limited", "GitHub asked to slow down.", resume);
        waitUntil = resume;
        break;
      }
      if (status !== 200) throw new SocialError(kindOfStatus(status, { wrote: false }), `GitHub refused the search (${status}).`);
      if (!body?.data || body.errors?.length) {
        failed++;
        cursors[key] = failedCursor(cursor, new Error(failure), ctx.now);
        continue;
      }
      const issueAfter = readIssues ? readPage(body.data.issues, "Issue", from, until, candidates) : null;
      const discussionAfter = readDiscussions ? readPage(body.data.discussions, "Discussion", from, until, candidates) : null;
      cursors[key] = issueAfter || discussionAfter ? { from, until, issueAfter, discussionAfter } : { since: stamp(until) };
      if (exhausted) {
        waitUntil = resume;
        break;
      }
    }
    return { candidates, cursors, waitUntil, failed: { asked, failed, last: failed ? failure : null } };
  },
});
