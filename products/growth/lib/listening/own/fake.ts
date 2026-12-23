import { createHash } from "node:crypto";
import { FAKE_CALLS, fakeDir, findReply, publishReply, type FakeScript } from "@/lib/social/routes/fake";
import type { Heard } from "./types";
import { MASTODON_READ_SCOPE, scopesOf } from "./mastodon";
import { OK, type OwnReading } from "./reading";
import { OWN_WORDS } from "./words";

/** The practice network's comments: nothing leaves the box, and with `SOCIAL_FAKE_DIR` unset nothing is heard. */

type FakeComment = NonNullable<FakeScript["comments"]>[number];
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const idOf = (accountId: string, c: FakeComment) => `fake:${accountId}:comment:${createHash("sha256").update(`${c.at}|${c.author}|${c.words}`).digest("hex").slice(0, 16)}`;

export const fakeReader: OwnReading = {
  network: "any",
  readable: (account) => {
    const scopes = scopesOf(account);
    return account.network === "mastodon" && scopes && !scopes.includes(MASTODON_READ_SCOPE) ? { state: "needs_permission", words: OWN_WORDS.needsPermission } : OK;
  },
  async read(_db, account, cursor) {
    FAKE_CALLS.push({ op: "comments", accountId: account.id, at: new Date() });
    if (!fakeDir()) return { heard: [], cursor };
    const since = typeof cursor.at === "string" ? Date.parse(cursor.at) : 0;
    const now = Date.now();
    const script = ((account.config as { fake?: FakeScript }).fake ?? {}).comments ?? [];
    const due = script.filter((c) => Date.parse(c.at) > since && Date.parse(c.at) <= now).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const handle = account.handle.replace(/^@/, "");
    const heard: Heard[] = due.map((c) => {
      const id = idOf(account.id, c);
      const who = slug(c.author);
      return {
        kind: c.kind ?? "comment",
        accountId: account.id,
        network: account.network,
        remoteId: id,
        url: `https://practice.invalid/${account.network}/${encodeURIComponent(handle)}/${encodeURIComponent(id)}`,
        words: c.words,
        author: { name: c.author, handle: `${who}.example`, url: null, key: `${account.network}:practice:${who}` },
        publishedAt: new Date(c.at),
        postId: c.post ?? null,
        parent: c.parent ? { remote_id: c.parent, url: `https://practice.invalid/${account.network}/${encodeURIComponent(handle)}/${encodeURIComponent(c.parent)}` } : null,
        threadRoot: c.parent ?? id,
      };
    });
    const last = due.at(-1);
    return { heard, cursor: last ? { ...cursor, at: last.at } : cursor };
  },
  reply: async (_db, account, r, t) => publishReply(account, { replyId: t.replyId, to: t.mention.remoteId, text: r.text }, t),
  find: async (_db, account, t) => findReply(account, t),
};
