import { eq } from "drizzle-orm";
import { ensurePersonalSpace } from "@/lib/auth/provision";
import { getDb } from "@/lib/db/client";
import { spaces, users } from "@/lib/db/schema";
import { EMAIL_WHENS } from "@codefox/shared/notifications/email.ts";
import { togetherSettings } from "@/lib/config/env";
import { WAITING_EVERY } from "@/lib/notifications/defaults";
import { connOf, inboxOn } from "@/lib/notifications/inbox";
import { noticeSettingsOf, setNoticeSettings, type SettingsChange } from "@/lib/notifications/settings";
import { TOPICS, type EmailWhen, type Topic } from "@/lib/notifications/topics";
import { getPage } from "@/lib/pages/queries";
import { COLLABORATION_FROM, isCollaborationFrom, isReviewAsks, REVIEW_ASKS, type SpaceCollaboration } from "@/lib/spaces/collaboration";
import { setSpaceCollaboration } from "@/lib/spaces/write";
import { setOfferOrganisationTemplates } from "@/lib/templates/settings";
import { isWatching, watchingSpace, watchState } from "@/lib/watches/read";
import { setPageWatch, setSpaceWatch } from "@/lib/watches/watch";
import type { McpCtx } from "./auth";
import { findSpace, json, KEY_REFUSED, KEY_REUSED, keyDescription, keyOf, NOT_FOUND_PAGE, NOT_FOUND_SPACE, oncePerKey, refuse, refuseThrown, str, viewerOf, WRITE, type Tool } from "./answer";

/**
 * Phase 3's settings over MCP (design §9, §12), each as its
 * screen changes it and through the same function, each kept once per idempotency key (`oncePerKey`):
 *
 * - `set_space_collaboration`: a space's managers' `comments_from`, `suggestions_from`, `review_asks` and
 *   `offer_organisation_templates`, audited; an agent acts only while a person manages the space beside it.
 *   "AI writes directly" is read here and never switched (question 4): a setting that decides what AI may do
 *   is not one an AI sets.
 * - `watch`: a page (alone, or with everything inside it) or a space, or stop watching, as the person.
 * - `set_notification_choices`: the person's own choices, as in the bell's settings.
 *
 * The last two are a person's: an agent identity is told nothing (it has no inbox), so it is refused.
 */

const PERSON_ONLY = () => refuse("forbidden", "An agent identity is told nothing (it has no inbox or mail), so watching and notification choices are a person's.", {}, { fix: "Ask a person to watch it, or read what changed yourself with page_history.", who: "a-person" });

/** The space's collaboration settings now, with the switch only a person changes. */
async function collaborationOf(spaceId: string) {
  const [row] = await getDb()
    .select({ commentsFrom: spaces.commentsFrom, suggestionsFrom: spaces.suggestionsFrom, reviewAsks: spaces.reviewAsks, offers: spaces.offerOrganisationTemplates, ai: spaces.aiWritesDirectly })
    .from(spaces)
    .where(eq(spaces.id, spaceId));
  return { comments_from: row!.commentsFrom, suggestions_from: row!.suggestionsFrom, review_asks: row!.reviewAsks, offer_organisation_templates: row!.offers, ai_writes_directly: row!.ai };
}

export const setSpaceCollaborationTool: Tool = {
  def: {
    name: "set_space_collaboration",
    title: "Set who comments and suggests in a space",
    description:
      `For a space's managers, as its settings screen: who may comment on its pages (comments_from) and who may suggest changes to its docs (suggestions_from), each ${COLLABORATION_FROM.map((v) => `"${v}"`).join(" or ")} ` +
      `(everyone who reads the space, or its editors); who is asked to review a suggestion (review_asks: ${REVIEW_ASKS.map((v) => `"${v}"`).join(", ")}: the page's editors who watch it, every editor, or the managers); ` +
      "and whether New page offers the organisation's templates beside the space's own (offer_organisation_templates). Only what you send changes; with nothing, it answers the settings. " +
      'Never a personal space. An agent changes them only while a person manages the space beside it. "AI writes directly" is answered, never set here: a person switches it on the space\'s settings ("AI edits save at once").',
    inputSchema: {
      type: "object",
      properties: {
        space: { type: "string", description: "The space's id or slug (list_spaces)." },
        comments_from: { type: "string", enum: [...COLLABORATION_FROM], description: "Who may comment: everyone who reads the space, or its editors." },
        suggestions_from: { type: "string", enum: [...COLLABORATION_FROM], description: "Who may suggest changes: everyone who reads the space, or its editors." },
        review_asks: { type: "string", enum: [...REVIEW_ASKS], description: "Who is asked to review a suggestion." },
        offer_organisation_templates: { type: "boolean", description: "Whether New page here offers the organisation's templates too." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["space", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    const space = await findSpace(ctx, str(args.space));
    if (!space) return NOT_FOUND_SPACE();
    const change: Partial<SpaceCollaboration> = {};
    for (const [arg, field] of [["comments_from", "commentsFrom"], ["suggestions_from", "suggestionsFrom"]] as const) {
      if (args[arg] === undefined) continue;
      if (!isCollaborationFrom(args[arg])) return refuse("invalid-argument", `${arg} is ${COLLABORATION_FROM.map((v) => `"${v}"`).join(" or ")}.`);
      change[field] = args[arg];
    }
    if (args.review_asks !== undefined) {
      if (!isReviewAsks(args.review_asks)) return refuse("invalid-argument", `review_asks is ${REVIEW_ASKS.map((v) => `"${v}"`).join(", ")}.`);
      change.reviewAsks = args.review_asks;
    }
    const offer = args.offer_organisation_templates;
    if (offer !== undefined && typeof offer !== "boolean") return refuse("invalid-argument", "offer_organisation_templates is true or false.");
    const viewer = viewerOf(ctx);
    let replayed = false;
    if (Object.keys(change).length || offer !== undefined) {
      try {
        const done = await oncePerKey(viewer, key, space.id, ["set_space_collaboration", space.id, change, offer ?? null], async (tx) => {
          if (Object.keys(change).length) await setSpaceCollaboration(tx, viewer, space.id, change);
          if (offer !== undefined) await setOfferOrganisationTemplates(tx, viewer, space.id, offer);
        });
        if (!done.ok) return KEY_REUSED();
        replayed = done.replayed;
      } catch (e) {
        return refuseThrown(e, "Could not change the settings.");
      }
    }
    return json({ space: space.slug, ...(await collaborationOf(space.id)), replayed });
  },
};

export const watchTool: Tool = {
  def: {
    name: "watch",
    title: "Watch a page or a space",
    description:
      "As the person you act for: watch a page (with branch true, it and every page inside it) or a whole space, or stop watching (watching false), as the eye on a page or a space does. " +
      "Watching tells them of each change in their inbox and digest, as their notification choices say. Stopping a page wins over a watch on its space or a page above it. " +
      "Answers whether they watch it now. An agent identity watches nothing.",
    inputSchema: {
      type: "object",
      properties: {
        page_id: { type: "string", description: "A page to watch, or stop watching." },
        space: { type: "string", description: "Or a space (id or slug)." },
        branch: { type: "boolean", description: "With page_id and watching true: the page and everything inside it." },
        watching: { type: "boolean", description: "true to watch, false to stop." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["watching", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    if (ctx.user.kind === "agent") return PERSON_ONLY();
    if (typeof args.watching !== "boolean") return refuse("invalid-argument", "watching is true or false.");
    if (args.branch !== undefined && typeof args.branch !== "boolean") return refuse("invalid-argument", "branch is true or false.");
    const pageId = str(args.page_id);
    const spaceRef = str(args.space);
    if (!pageId === !spaceRef) return refuse("invalid-argument", "Send page_id or space: the one to watch.");
    if (args.branch === true && (!pageId || !args.watching)) return refuse("invalid-argument", "branch is for watching a page and everything inside it: send it with page_id and watching true.");
    const viewer = viewerOf(ctx);
    const db = getDb();
    try {
      if (pageId) {
        const page = await getPage(db, viewer, pageId);
        if (!page) return NOT_FOUND_PAGE();
        const mode = !args.watching ? "stopped" : args.branch ? "branch" : "page";
        const done = await oncePerKey(viewer, key, page.space.id, ["watch", page.id, mode], (tx) => setPageWatch(tx, viewer, page.id, mode));
        if (!done.ok) return KEY_REUSED();
        const now = await watchState(db, viewer, page.id);
        return json({ page_id: page.id, watching: isWatching(now), mode: now.mode, through: now.through, replayed: done.replayed });
      }
      const space = await findSpace(ctx, spaceRef);
      if (!space) return NOT_FOUND_SPACE();
      const done = await oncePerKey(viewer, key, space.id, ["watch-space", space.id, args.watching], (tx) => setSpaceWatch(tx, viewer, space.id, args.watching as boolean));
      if (!done.ok) return KEY_REUSED();
      return json({ space: space.slug, watching: await watchingSpace(db, viewer, space.id), replayed: done.replayed });
    } catch (e) {
      return refuseThrown(e, "Could not change what you watch.");
    }
  },
};

const isTopic = (v: unknown): v is Topic => (TOPICS as readonly unknown[]).includes(v);
const isEmailWhen = (v: unknown): v is EmailWhen => (EMAIL_WHENS as readonly unknown[]).includes(v);

const AI_MENTIONS = ["mention", "digest"] as const;

/** The person's settings and every topic's choice, as the bell's settings show them. */
async function choicesNow(ctx: McpCtx) {
  const db = getDb();
  const person = { id: ctx.user.id, organisationId: ctx.user.organisationId };
  const s = await noticeSettingsOf(db, person);
  const { topics } = await inboxOn(db).preferences(connOf(db), person.id);
  const { digestHour, defaultTimeZone } = togetherSettings();
  return {
    // One digest a day, at one hour for the whole install: nothing of it is a person's to set.
    digest: "daily",
    digest_hour: digestHour,
    time_zone: defaultTimeZone,
    own_hour: false,
    own_zone: false,
    watch_on_edit: s.watchOwn,
    topics: Object.fromEntries(topics.map((t) => [t.id, { inbox: t.inbox ?? true, email: t.email, own: t.own }])),
    waiting_summary: s.waitingEvery,
    own_waiting_summary: s.ownWaiting,
    ai_mentions: topics.find((t) => t.id === "mention-ai")?.email === "digest" ? "digest" : "mention",
  };
}

export const setNotificationChoicesTool: Tool = {
  def: {
    name: "set_notification_choices",
    title: "Set your notification choices",
    description:
      `As the person you act for, as the bell's notification settings and Settings, Notifications: for one topic (${TOPICS.join(", ")}), whether it reaches the inbox and when it is emailed ` +
      `(${EMAIL_WHENS.map((v) => `"${v}"`).join(", ")}: at once, in the daily digest, or never); whether they watch the pages they create or edit (watch_on_edit); ` +
      "whether a mention an AI makes of them is told at once or in the digest (ai_mentions, the choices of the mention-ai topic); and how often they are told what waits for them to review " +
      `(waiting_summary: ${WAITING_EVERY.map((v) => `"${v}"`).join(", ")}, at the digest's hour, or null for the organisation's; it reaches them as the proposal topic does, and list_waiting reads it). ` +
      "The digest is one mail a day at one hour for the whole install, so digest, digest_hour and time_zone are no longer a person's to set: they are answered, and only their usual values (daily, null, null) are accepted. " +
      "Only what you send changes; with nothing, it answers their choices. An agent identity has none.",
    inputSchema: {
      type: "object",
      properties: {
        topic: { type: "string", enum: [...TOPICS], description: "The topic inbox and email are for." },
        inbox: { type: "boolean", description: "With topic: whether it reaches the inbox." },
        email: { type: "string", enum: [...EMAIL_WHENS], description: "With topic: emailed at once, in the digest, or not at all." },
        digest: { type: "string", enum: ["daily", "weekdays", "off"], description: 'No longer a person\'s choice: the digest is daily for everyone. Only "daily" is accepted.' },
        digest_hour: { type: ["integer", "null"], minimum: 0, maximum: 23, description: "No longer a person's choice: the digest goes at the install's hour. Only null is accepted." },
        time_zone: { type: ["string", "null"], description: "No longer a person's choice: the digest goes in the install's time zone. Only null is accepted." },
        watch_on_edit: { type: "boolean", description: "Whether they watch the pages they create or edit." },
        waiting_summary: { type: ["string", "null"], enum: [...WAITING_EVERY, null], description: "How often they are told what waits for them to review; null for the organisation's." },
        ai_mentions: { type: "string", enum: [...AI_MENTIONS], description: 'A mention an AI makes of them: told like their mentions are now ("mention"), or gathered into the digest ("digest").' },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    if (ctx.user.kind === "agent") return PERSON_ONLY();
    const topic = args.topic;
    if (topic !== undefined && !isTopic(topic)) return refuse("invalid-argument", `topic is one of ${TOPICS.join(", ")}.`);
    if (args.inbox !== undefined && typeof args.inbox !== "boolean") return refuse("invalid-argument", "inbox is true or false.");
    if (args.email !== undefined && !isEmailWhen(args.email)) return refuse("invalid-argument", `email is ${EMAIL_WHENS.map((v) => `"${v}"`).join(", ")}.`);
    if ((args.inbox !== undefined || args.email !== undefined) !== (topic !== undefined)) return refuse("invalid-argument", "inbox and email are one topic's: send them with topic, and topic with at least one of them.");
    // The digest is the install's now: what a person could set before is accepted only as what it already is.
    if ((args.digest !== undefined && args.digest !== "daily") || (args.digest_hour !== undefined && args.digest_hour !== null) || (args.time_zone !== undefined && args.time_zone !== null))
      return refuse("refused", "The digest is one mail a day at one hour for the whole install, so a person no longer sets its schedule, hour or time zone.", {}, { fix: "Whoever runs the server sets LIBRARY_DIGEST_HOUR and LIBRARY_DEFAULT_TIME_ZONE; a person chooses which topics reach the digest.", who: "operator" });
    const change: SettingsChange = {};
    if (args.watch_on_edit !== undefined) {
      if (typeof args.watch_on_edit !== "boolean") return refuse("invalid-argument", "watch_on_edit is true or false.");
      change.watchOwn = args.watch_on_edit;
    }
    if (args.waiting_summary !== undefined) {
      if (args.waiting_summary !== null && !(WAITING_EVERY as readonly unknown[]).includes(args.waiting_summary)) return refuse("invalid-argument", `waiting_summary is ${WAITING_EVERY.map((v) => `"${v}"`).join(", ")}, or null for the organisation's.`);
      change.waitingEvery = args.waiting_summary as SettingsChange["waitingEvery"];
    }
    if (args.ai_mentions !== undefined && !(AI_MENTIONS as readonly unknown[]).includes(args.ai_mentions)) return refuse("invalid-argument", `ai_mentions is ${AI_MENTIONS.map((v) => `"${v}"`).join(" or ")}.`);
    const person = { id: ctx.user.id, organisationId: ctx.user.organisationId };
    let replayed = false;
    if (topic !== undefined || args.ai_mentions !== undefined || Object.keys(change).length) {
      // A person's choices are in no space: their receipt is kept against their personal space, which every person has.
      const [me] = await getDb().select({ email: users.email }).from(users).where(eq(users.id, person.id));
      const personal = await ensurePersonalSpace(getDb(), { ...person, email: me!.email });
      const asked = { topic: topic ?? null, inbox: args.inbox ?? null, email: args.email ?? null, ai_mentions: args.ai_mentions ?? null, ...change };
      const done = await oncePerKey(viewerOf(ctx), key, personal, ["set_notification_choices", asked], async (tx) => {
        const inbox = inboxOn(tx);
        const conn = connOf(tx);
        const email: Record<string, EmailWhen> = {};
        const inboxChoices: Record<string, boolean> = {};
        if (topic !== undefined) {
          if (args.email !== undefined) email[topic] = args.email as EmailWhen;
          if (args.inbox !== undefined) inboxChoices[topic] = args.inbox as boolean;
        }
        if (args.ai_mentions !== undefined) {
          // A mention an AI makes is a topic of its own: "mention" is the person's choice for mentions now, "digest" keeps it for the digest.
          const mention = (await inbox.preferences(conn, person.id)).topics.find((t) => t.id === "mention")!;
          email["mention-ai"] = args.ai_mentions === "digest" ? "digest" : mention.email;
          inboxChoices["mention-ai"] = mention.inbox ?? true;
        }
        if (Object.keys(email).length || Object.keys(inboxChoices).length) await inbox.applyPreferences(conn, person.id, { email, inbox: inboxChoices });
        if (Object.keys(change).length) await setNoticeSettings(tx, person, change);
      });
      if (!done.ok) return KEY_REUSED();
      replayed = done.replayed;
    }
    return json({ ...(await choicesNow(ctx)), replayed });
  },
};
