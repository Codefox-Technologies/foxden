import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { archiveTopic, createTopic, listTopics, restoreTopic, updateTopic } from "@/lib/audience/topics";
import { AUDIENCE_RULES, LIMITS, RULE_COPY } from "@/lib/audience/words";
import { getDb } from "@/lib/db/client";
import { ADD, answer, CHANGE, READ, refuse, type Tool } from "./kit";

/** Who a topic reaches, and archiving one, are for a person who can manage Growth. */

const RULE = {
  type: "string",
  enum: [...AUDIENCE_RULES],
  description:
    "Who a mail on it reaches: subscribed (only contacts who asked, the default), customers (also contacts subscribed as " +
    "existing customers), not_unsubscribed (everyone who has not unsubscribed from it). For a manager to choose",
} as const;

const listTopicsTool: Tool = {
  def: {
    name: "list_topics",
    title: "List topics",
    description:
      "List what contacts can subscribe to, as the Topics page does: each topic's topic_id, name, description, who a mail on " +
      "it reaches (its rule, in a sentence), and how many contacts are subscribed and unsubscribed. include_archived adds " +
      "the archived ones.",
    inputSchema: { type: "object", properties: { include_archived: { type: "boolean", description: "true: archived topics too" } } },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const rows = await listTopics(getDb(), { archived: args.include_archived === true });
    return answer({
      topics: rows.map((t) => ({
        topic_id: t.id,
        name: t.name,
        description: t.description,
        rule: t.rule,
        reaches: RULE_COPY[t.rule].sentence,
        subscribed: t.subscribed,
        unsubscribed: t.unsubscribed,
        archived: t.archivedAt !== null,
      })),
    });
  },
};

const createTopicTool: Tool = {
  def: {
    name: "create_topic",
    title: "Add a topic",
    description:
      "Add a topic contacts can subscribe to, as the Topics page's Add a topic does: a name no live topic has, what it is " +
      "about, and who a mail on it reaches (a rule other than subscribed is a manager's choice). Returns { topic_id, name, rule }.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", maxLength: LIMITS.topicName, description: "Its name, for example Product news" },
        description: { type: "string", maxLength: LIMITS.topicDescription, description: "What it is about" },
        rule: RULE,
      },
      required: ["name"],
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await createTopic(getDb(), ctx.user, { name: args.name, description: args.description, rule: args.rule });
    if (isRefused(done)) return refuse(done.error);
    return answer({ topic_id: done.id, name: done.name, rule: done.rule });
  },
};

const updateTopicTool: Tool = {
  def: {
    name: "update_topic",
    title: "Change a topic",
    description:
      "Rename a topic, describe it, or choose who a mail on it reaches, as the Topics page's Edit does: only what is passed " +
      "changes, and the rule is a manager's. Returns { topic_id, changed }.",
    inputSchema: {
      type: "object",
      properties: {
        topic_id: { type: "string", description: "A topic_id from list_topics" },
        name: { type: "string", maxLength: LIMITS.topicName, description: "Its new name" },
        description: { type: "string", maxLength: LIMITS.topicDescription, description: "What it is about; an empty string clears it" },
        rule: RULE,
      },
      required: ["topic_id"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await updateTopic(getDb(), ctx.user, strArg(args.topic_id), { name: args.name, description: args.description, rule: args.rule });
    if (isRefused(done)) return refuse(done.error);
    return answer({ topic_id: done.id, changed: done.changed });
  },
};

const archiveTopicTool: Tool = {
  def: {
    name: "archive_topic",
    title: "Archive a topic",
    description:
      "Archive a topic, as the Topics page's Archive does, for a person who can manage the app: nobody can subscribe to it " +
      "or leave it, and nothing is mailed on it; its subscribers' consent record is kept. Returns { topic_id, archived }.",
    inputSchema: { type: "object", properties: { topic_id: { type: "string", description: "A topic_id from list_topics" } }, required: ["topic_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await archiveTopic(getDb(), ctx.user, strArg(args.topic_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ topic_id: done.id, archived: done.archived });
  },
};

const restoreTopicTool: Tool = {
  def: {
    name: "restore_topic",
    title: "Bring back an archived topic",
    description:
      "Bring an archived topic back, as the Topics page's Restore does, for a person who can manage the app: contacts can " +
      "subscribe to it and leave it again, and mail can go out on it; its subscribers are as they were. Refused while a " +
      "topic in use has its name. list_topics with include_archived names the archived ones. Returns { topic_id, restored }.",
    inputSchema: { type: "object", properties: { topic_id: { type: "string", description: "An archived topic's topic_id, from list_topics with include_archived" } }, required: ["topic_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await restoreTopic(getDb(), ctx.user, strArg(args.topic_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ topic_id: done.id, restored: done.restored });
  },
};

export const topicTools: readonly Tool[] = [listTopicsTool, createTopicTool, updateTopicTool, archiveTopicTool, restoreTopicTool];
