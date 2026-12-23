import { iso, strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { checkReply, deleteReply, draftReply, resolveReply, sendReply, takeBackReply, updateReply, type ReplyView } from "@/lib/listening/replies";
import { REPLY_STATE_WORDS } from "@/lib/listening/reply-words";
import { ADD, answer, CHANGE, confirmProp, DESTROY, READ, refuse, SEND, type Tool } from "./kit";

/**
 * Anything a tool asks to send waits for a person while the hold is on, and on LinkedIn always; taking an ask back
 * and deleting a draft are never held. Release and Send back are a person's, on the item: no tool does them.
 */

const REPLY_ID = { type: "string", description: "The answer's id (rpl_...), from draft_reply or get_inbox_item" } as const;

export function replyOut(r: ReplyView) {
  return {
    reply_id: r.id,
    item_id: r.mentionId,
    account: r.account ? { account_id: r.account.id, network: r.account.network, handle: r.account.handle } : null,
    text: r.text,
    version: r.version,
    state: r.state,
    words: REPLY_STATE_WORDS[r.state],
    url: r.remoteUrl,
    sent_at: iso(r.sentAt),
    prepared_by_agent: r.preparedByAgent,
    suggested_by_ai: r.suggestedByAi,
    ...(r.askedBy ? { asked: { by: r.askedBy.name, at: iso(r.askedAt), note: r.askNote, version: r.askedVersion } } : {}),
    ...(r.sentBack ? { sent_back: { by: r.sentBack.by, at: iso(r.sentBack.at), reason: r.sentBack.reason } } : {}),
    ...(r.released ? { released: { by: r.released.by, at: iso(r.released.at), via: r.released.via } } : {}),
    ...(r.failureDetail && (r.state === "failed" || r.state === "unknown") ? { why: r.failureDetail } : {}),
  };
}

const draftReplyTool: Tool = {
  def: {
    name: "draft_reply",
    title: "Write a draft reply to a comment on a post, or to a mention, in the inbox",
    description:
      "Write the company's reply to a comment on its post, or to a mention, as a draft: its text, and the company account it goes from (get_inbox_item's answer_from; needed only when " +
      "there are several). Nothing is sent: check_reply says what the network gets, then send_reply. An item from a source the app cannot post to " +
      "(Hacker News, the news, a feed, Reddit) is refused with where to answer it. Returns the answer with what stops it.",
    inputSchema: { type: "object", properties: { item_id: { type: "string", description: "The item's id (mnt_...), from list_inbox" }, text: { type: "string", description: "The answer, as it should read" }, account_id: { type: "string", description: "Optional: the company account it goes from, from get_inbox_item's answer_from" } }, required: ["item_id", "text"] },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const made = await draftReply(db, ctx.user, strArg(args.item_id), { text: args.text, accountId: args.account_id }, "tool");
    if (isRefused(made)) return refuse(made.error);
    const checked = await checkReply(db, ctx.user, made.id);
    return answer({ reply: replyOut(made), ...(isRefused(checked) ? {} : { length: checked.used, max: checked.max, stops: checked.stops, advice: checked.advice }) });
  },
};

const updateReplyTool: Tool = {
  def: {
    name: "update_reply",
    title: "Change a draft answer's words or account",
    description:
      "Change a draft answer's text or the account it goes from: only what is given; the version moves on. A change to an answer that waits for a person " +
      "takes it back to a draft, and the answer says so in said. One that went, or is going, is not changed.",
    inputSchema: { type: "object", properties: { reply_id: REPLY_ID, text: { type: "string", description: "Optional: the new text" }, account_id: { type: "string", description: "Optional: another company account it may go from (get_inbox_item's answer_from)" } }, required: ["reply_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await updateReply(getDb(), ctx.user, strArg(args.reply_id), { text: args.text, accountId: args.account_id });
    if (isRefused(done)) return refuse(done.error);
    return answer({ reply: replyOut(done.reply), changed: done.changed, ...(done.said ? { said: done.said } : {}) });
  },
};

const checkReplyTool: Tool = {
  def: {
    name: "check_reply",
    title: "Check an answer the way its network will take it",
    description:
      "Check an answer as its network counts it: its length and the network's limit, what stops it (over the limit, a [placeholder] left in, an account " +
      "that needs reconnecting), advice (on Mastodon, name the author so they are told), what send_reply does for you (sends, or asks a person) and who " +
      "lets a waiting one go (anyone who can use the app, or only managers). Changes nothing.",
    inputSchema: { type: "object", properties: { reply_id: REPLY_ID }, required: ["reply_id"] },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const checked = await checkReply(getDb(), ctx.user, strArg(args.reply_id));
    if (isRefused(checked)) return refuse(checked.error);
    return answer({ reply: replyOut(checked.reply), length: checked.used, max: checked.max, stops: checked.stops, advice: checked.advice, send_reply: checked.viewer === "send" ? "sends" : "asks a person", released_by: checked.releasedBy === "managers" ? `a person who can manage ${HEAD.name}` : "any person who can use the app" });
  },
};

const sendReplyTool: Tool = {
  def: {
    name: "send_reply",
    title: "Answer an inbox item from the company's account, or ask a person to",
    description:
      "Put a draft answer under its item from the company's account. While the hold is on (and always on LinkedIn) it waits for a person instead: it becomes an ask in " +
      "Waiting for you, with your note, and a person releases it or sends it back with a reason (get_inbox_item shows it). Pass version (from draft_reply " +
      "or get_inbox_item) to be refused, with nothing sent, if it changed since. An answer that went cannot be called back. Returns the answer and asked.",
    inputSchema: {
      type: "object",
      properties: {
        reply_id: REPLY_ID,
        note: { type: "string", description: "Optional: a note for the person who decides, when it waits for one" },
        version: { type: "integer", description: "Optional: the version you read; refused if it changed since" },
        ...confirmProp("reply_id"),
      },
      required: ["reply_id", "confirm"],
    },
    annotations: SEND,
    confirm: { arg: "reply_id" },
  },
  handler: async (ctx, args) => {
    const done = await sendReply(getDb(), ctx.user, strArg(args.reply_id), { note: args.note, version: args.version, via: "tool" });
    if (isRefused(done)) return refuse(done.error);
    return answer({ reply: replyOut(done.reply), asked: done.asked });
  },
};

const takeBackReplyTool: Tool = {
  def: {
    name: "take_back_reply",
    title: "Take back an answer that waits for a person",
    description: "Take back an answer that waits for a person: it becomes a draft again, to change or delete. Never held, for anyone. Returns the answer.",
    inputSchema: { type: "object", properties: { reply_id: REPLY_ID }, required: ["reply_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await takeBackReply(getDb(), ctx.user, strArg(args.reply_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ reply: replyOut(done.reply), changed: done.changed });
  },
};

const deleteReplyTool: Tool = {
  def: {
    name: "delete_reply",
    title: "Delete a draft answer",
    description: "Delete a draft answer for good. Only a draft: an answer that waits is taken back first (take_back_reply), and one that went stays in the conversation.",
    inputSchema: { type: "object", properties: { reply_id: REPLY_ID, ...confirmProp("reply_id") }, required: ["reply_id", "confirm"] },
    annotations: DESTROY,
    confirm: { arg: "reply_id" },
  },
  handler: async (ctx, args) => {
    const done = await deleteReply(getDb(), ctx.user, strArg(args.reply_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ deleted: done.deleted });
  },
};

const resolveReplyTool: Tool = {
  def: {
    name: "resolve_reply",
    title: "Say whether an answer of unknown fate is there",
    description:
      "For an answer whose arrival is not known (sent, no word back, and its network cannot be asked): outcome sent when it is there (its item is then " +
      "done; url, optionally, its address), or not_sent when it is not. Look at the conversation on the network first. Returns the answer.",
    inputSchema: { type: "object", properties: { reply_id: REPLY_ID, outcome: { type: "string", enum: ["sent", "not_sent"], description: "sent when it is there, not_sent when it is not" }, url: { type: "string", description: "Optional: the answer's address, when it is there" } }, required: ["reply_id", "outcome"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await resolveReply(getDb(), ctx.user, strArg(args.reply_id), { outcome: args.outcome, url: args.url });
    if (isRefused(done)) return refuse(done.error);
    return answer({ reply: replyOut(done.reply) });
  },
};

export const replyTools: readonly Tool[] = [draftReplyTool, updateReplyTool, checkReplyTool, sendReplyTool, takeBackReplyTool, deleteReplyTool, resolveReplyTool];
