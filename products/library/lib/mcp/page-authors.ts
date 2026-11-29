/**
 * A doc's Show authors over MCP (everything a screen does, a tool does): who last wrote each block of
 * the page as it reads now, from lib/history/authors.ts, the function the button runs, as the caller.
 *
 * It tells a reader nothing History does not: who wrote each version, and when. The text it answers is the latest
 * version's own, so it keeps read_page's rules for that version: an agent identity never reads a credential-flagged
 * one, and a version saved from outside text carries the reminder that it is data.
 */
import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { versions } from "@/lib/db/schema";
import { BLOCK_TEXT_CHARS, MAX_AUTHOR_VERSIONS, pageAuthors } from "@/lib/history/authors";
import { untrustedOf } from "@/lib/write/untrusted";
import type { McpCtx } from "./auth";
import { FLAGGED_FOR_AGENT, json, NOT_FOUND_PAGE, refuse, str, viewerOf, type Tool } from "./answer";
import { noteUntrusted } from "./held";
import { READ, want } from "./kit";

const HISTORY_INSTEAD = { fix: "page_history names who wrote each version of the page, and when.", who: "you" } as const;

/** Each reason pageAuthors has no answer, in words. */
const UNAVAILABLE = {
  "not-a-doc": () => refuse("not-a-doc", "page_authors reads a doc's blocks, and this page holds a file or an artifact.", {}, HISTORY_INSTEAD),
  "too-large": () => refuse("too-large", "This doc's latest version is too large to compare block by block.", {}, HISTORY_INSTEAD),
  "no-versions": () => refuse("no-such-version", "This page has no saved version yet, so no part of it has an author. Changes not yet saved as a version are not counted.", {}, { fix: null, who: "you" }),
} as const;

export const pageAuthorsTool: Tool = {
  def: {
    name: "page_authors",
    title: "Who wrote each part of a doc",
    description:
      "As a doc's Show authors: who wrote each part of it as it reads now. blocks are its latest version's (version), in reading order, each with its text (the first " +
      `${BLOCK_TEXT_CHARS} characters, to say which part you mean) and the version that last changed it; versions lists those versions, newest first, with their authors, created_at and machine ` +
      '("Written by Claude", "From git"; null for a person\'s own edit). ' +
      `It reads the last ${MAX_AUTHOR_VERSIONS} versions, from version from: truncated true means older ones were not read, and a block whose version is null was written before version from. ` +
      "Changes not yet saved as a version are not counted. Doc pages only. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: { page_id: { type: "string", description: "The page's id (pge_...), as list_pages, search or read_page give it." } },
      required: ["page_id"],
      additionalProperties: false,
    },
    annotations: READ,
  },
  handler: async (ctx: McpCtx, args) => {
    const wrong = want.str(args, "page_id", true);
    if (wrong) return refuse("invalid-argument", wrong);
    const db = getDb();
    const found = await pageAuthors(db, viewerOf(ctx), str(args.page_id));
    if (!found) return NOT_FOUND_PAGE();
    if (found.kind === "unavailable") return UNAVAILABLE[found.reason]();
    const org = ctx.user.organisationId;
    if (ctx.user.kind === "agent") {
      const [latest] = await db
        .select({ flagged: versions.credentialFlagged })
        .from(versions)
        .where(and(eq(versions.organisationId, org), eq(versions.pageId, found.pageId), eq(versions.number, found.version)));
      if (latest?.flagged) return FLAGGED_FOR_AGENT();
    }
    const untrusted = (await untrustedOf(db, org, found.pageId, [found.version])).get(found.version);
    return noteUntrusted(
      json({
        page_id: found.pageId,
        version: found.version,
        from: found.from,
        truncated: found.truncated,
        blocks: found.blocks.map((b) => ({ version: b.version, text: b.text })),
        versions: found.versions.map((v) => ({ number: v.number, created_at: v.createdAt, authors: v.authors, machine: v.machine, channel: v.channel })),
        ...(untrusted ? { untrusted_source: untrusted } : {}),
        ...(found.truncated ? { message: `Only versions ${found.from} to ${found.version} were read: a block whose version is null was written before version ${found.from}.` } : {}),
      }),
      untrusted,
    );
  },
};
