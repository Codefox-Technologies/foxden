import { eq } from "drizzle-orm";
import { ensurePersonalSpace } from "@/lib/auth/provision";
import { getDb } from "@/lib/db/client";
import { spaces, users } from "@/lib/db/schema";
import { AI_MENTIONS, allChoices, choicesFor, DIGEST_SCHEDULES, noticeSettingsOf, setNoticeSettings, setTopicChoices, type SettingsChange } from "@/lib/notifications/choices";
import { EMAIL_WHENS, isTimeZone, WAITING_EVERY } from "@/lib/notifications/defaults";
import { TOPICS, type EmailWhen, type Topic } from "@/lib/notifications/topics";
import { getPage } from "@/lib/pages/queries";
import { COLLABORATION_FROM, isCollaborationFrom, isReviewAsks, REVIEW_ASKS, type SpaceCollaboration } from "@/lib/spaces/collaboration";
import { setSpaceCollaboration } from "@/lib/spaces/write";
import { setOfferOrganisationTemplates } from "@/lib/templates/settings";
import { isWatching, watchingSpace, watchState } from "@/lib/watches/read";
import { setPageWatch, setSpaceWatch } from "@/lib/watches/watch";
import type { McpCtx } from "./auth";
import { findSpace, int, json, KEY_REFUSED, KEY_REUSED, keyDescription, keyOf, NOT_FOUND_PAGE, NOT_FOUND_SPACE, oncePerKey, refuse, refuseThrown, str, viewerOf, WRITE, type Tool } from "./answer";

/**
 * Phase 3's settings over MCP (design §9, §12), each as its
 * screen changes it and through the same function, each kept once per idempotency key (`oncePerKey`):
 *
 * - `set_space_collaboration`: a space's managers' `comments_from`, `suggestions_from`, `review_asks` and
 *   `offer_organisation_templates`, audited; an agent acts only while a person manages the space beside it.
 *   "AI writes directly" is read here and never switched (question 4): a setting that decides what AI may do
 *   is not one an AI sets.
 * - `watch`: a page (alone, or with everything inside it) or a space, or stop watching, as the person.
 * - `set_notification_choices`: the person's own choices, as on Settings, Notifications.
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

/** The person's settings and every topic's choice, as Settings, Notifications shows them. */
async function choicesNow(ctx: McpCtx) {
  const person = { id: ctx.user.id, organisationId: ctx.user.organisationId };
  const s = await noticeSettingsOf(getDb(), person);
  const choices = await allChoices(getDb(), person);
  return {
    digest: s.digest,
    digest_hour: s.digestHour,
    time_zone: s.timeZone,
    own_hour: s.ownHour,
    own_zone: s.ownZone,
    watch_on_edit: s.watchOwn,
    topics: Object.fromEntries(TOPICS.map((t) => [t, { inbox: choices[t].inbox, email: choices[t].email, own: choices[t].own }])),
    waiting_summary: s.waitingEvery,
    own_waiting_summary: s.ownWaiting,
    ai_mentions: s.aiMentions,
  };
}

export const setNotificationChoicesTool: Tool = {
  def: {
    name: "set_notification_choices",
    title: "Set your notification choices",
    description:
      `As the person you act for, as their Settings, Notifications: for one topic (${TOPICS.join(", ")}), whether it reaches the inbox and when it is emailed ` +
      `(${EMAIL_WHENS.map((v) => `"${v}"`).join(", ")}: at once, in the daily digest, or never); their digest (${DIGEST_SCHEDULES.map((v) => `"${v}"`).join(", ")}), its hour (0 to 23) and time zone (IANA, such as Europe/London; ` +
      "null for the organisation's); whether they watch the pages they create or edit (watch_on_edit); whether a mention an AI makes of them is told at once or in the digest (ai_mentions); and how often they are told what waits for them to review " +
      `(waiting_summary: ${WAITING_EVERY.map((v) => `"${v}"`).join(", ")}, at their digest's hour, or null for the organisation's; it reaches them as the proposal topic does, and list_waiting reads it). ` +
      "Only what you send changes; with nothing, it answers their choices. An agent identity has none.",
    inputSchema: {
      type: "object",
      properties: {
        topic: { type: "string", enum: [...TOPICS], description: "The topic inbox and email are for." },
        inbox: { type: "boolean", description: "With topic: whether it reaches the inbox." },
        email: { type: "string", enum: [...EMAIL_WHENS], description: "With topic: emailed at once, in the digest, or not at all." },
        digest: { type: "string", enum: [...DIGEST_SCHEDULES], description: "When the digest comes: every day, weekdays, or never." },
        digest_hour: { type: ["integer", "null"], minimum: 0, maximum: 23, description: "The digest's hour, 0 to 23; null for the organisation's." },
        time_zone: { type: ["string", "null"], description: "The digest's time zone (IANA); null for the organisation's." },
        watch_on_edit: { type: "boolean", description: "Whether they watch the pages they create or edit." },
        waiting_summary: { type: ["string", "null"], enum: [...WAITING_EVERY, null], description: "How often they are told what waits for them to review; null for the organisation's." },
        ai_mentions: { type: "string", enum: [...AI_MENTIONS], description: 'A mention an AI makes of them: told at once like any mention ("mention"), or gathered into the digest ("digest").' },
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
    const change: SettingsChange = {};
    if (args.digest !== undefined) {
      if (!(DIGEST_SCHEDULES as readonly unknown[]).includes(args.digest)) return refuse("invalid-argument", `digest is ${DIGEST_SCHEDULES.map((v) => `"${v}"`).join(", ")}.`);
      change.digest = args.digest as SettingsChange["digest"];
    }
    if (args.digest_hour !== undefined) {
      const hour = args.digest_hour === null ? null : int(args.digest_hour, "digest_hour", { min: 0 });
      if (typeof hour === "string" || (typeof hour === "number" && hour > 23)) return refuse("invalid-argument", "digest_hour is an hour from 0 to 23, or null for the organisation's.");
      change.digestHour = hour ?? null;
    }
    if (args.time_zone !== undefined) {
      if (args.time_zone !== null && (typeof args.time_zone !== "string" || !isTimeZone(args.time_zone))) return refuse("invalid-argument", "time_zone is an IANA time zone, such as Europe/London, or null for the organisation's.");
      change.timeZone = args.time_zone as string | null;
    }
    if (args.watch_on_edit !== undefined) {
      if (typeof args.watch_on_edit !== "boolean") return refuse("invalid-argument", "watch_on_edit is true or false.");
      change.watchOwn = args.watch_on_edit;
    }
    if (args.waiting_summary !== undefined) {
      if (args.waiting_summary !== null && !(WAITING_EVERY as readonly unknown[]).includes(args.waiting_summary)) return refuse("invalid-argument", `waiting_summary is ${WAITING_EVERY.map((v) => `"${v}"`).join(", ")}, or null for the organisation's.`);
      change.waitingEvery = args.waiting_summary as SettingsChange["waitingEvery"];
    }
    if (args.ai_mentions !== undefined) {
      if (!(AI_MENTIONS as readonly unknown[]).includes(args.ai_mentions)) return refuse("invalid-argument", `ai_mentions is ${AI_MENTIONS.map((v) => `"${v}"`).join(" or ")}.`);
      change.aiMentions = args.ai_mentions as SettingsChange["aiMentions"];
    }
    const person = { id: ctx.user.id, organisationId: ctx.user.organisationId };
    let replayed = false;
    if (topic !== undefined || Object.keys(change).length) {
      // A person's choices are in no space: their receipt is kept against their personal space, which every person has.
      const [me] = await getDb().select({ email: users.email }).from(users).where(eq(users.id, person.id));
      const personal = await ensurePersonalSpace(getDb(), { ...person, email: me!.email });
      const asked = { topic: topic ?? null, inbox: args.inbox ?? null, email: args.email ?? null, ...change };
      const done = await oncePerKey(viewerOf(ctx), key, personal, ["set_notification_choices", asked], async (tx) => {
        if (topic !== undefined) {
          const now = await choicesFor(tx, person, topic);
          await setTopicChoices(tx, person, topic, { inbox: (args.inbox as boolean | undefined) ?? now.inbox, email: (args.email as EmailWhen | undefined) ?? now.email });
        }
        if (Object.keys(change).length) await setNoticeSettings(tx, person, change);
      });
      if (!done.ok) return KEY_REUSED();
      replayed = done.replayed;
    }
    return json({ ...(await choicesNow(ctx)), replayed });
  },
};
