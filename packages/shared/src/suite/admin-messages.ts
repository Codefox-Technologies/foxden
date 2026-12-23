/**
 * What Admin asks an app, signed with the app's feed secret. What an answer may carry, and what must never cross,
 * is where its schemas are.
 */
import { z } from "zod";
import { ACTIVITY_PAGE_MAX, activityPageSchema, type ActivityPage } from "../contracts/activity.ts";
import { doNotContactAnswerSchema, type DoNotContactAnswer } from "../contracts/do-not-contact.ts";
import { handOverAnswerSchema, holdingsAnswerSchema, type HandOverAnswer, type HoldingsAnswer } from "../contracts/hand-over.ts";
import { outsideSharesAnswerSchema, outsideShareStoppedSchema, outsideShareStopSchema, type OutsideSharesAnswer, type OutsideShareStop } from "../contracts/outside-shares.ts";
import { memberInvitationResultSchema, memberInvitationSchema, type MemberInvitation, type MemberInvitationResult } from "../contracts/provision.ts";
import { tickedSchema, tickSchema, todayAskSchema, type TodayTick, type TodayTicked } from "../contracts/today.ts";
import type { InboxOp } from "../notifications/inbox-http.ts";
import type { UpdatesStatus } from "../updates/status.ts";
import type { SuiteMessage } from "./message.ts";

const ADMIN = ["management"] as const;
const nothing = z.object({}).strict();
const userId = z.string().min(1).max(200);

/** The app's row on Admin's Products page (`../contracts/mirror.ts`). */
export const mirrorRead: SuiteMessage<Record<string, never>, Record<string, unknown>> = { name: "mirror.read", from: ADMIN, ask: nothing };

/** A page of the app's activity log after a position (`../contracts/activity.ts`). */
export const activityRead: SuiteMessage<{ after: string | null; limit: number }, ActivityPage> = {
  name: "activity.read",
  from: ADMIN,
  ask: z.object({ after: z.string().max(400).nullable(), limit: z.number().int().min(1).max(ACTIVITY_PAGE_MAX) }).strict(),
  answer: activityPageSchema,
};

/** Invite one person, or make one agent (`../contracts/provision.ts`). */
export const memberInvite: SuiteMessage<MemberInvitation, MemberInvitationResult> = {
  name: "member.invite",
  from: ADMIN,
  changes: true,
  ask: memberInvitationSchema,
  answer: memberInvitationResultSchema,
};

const ids = z.array(z.string()).max(500).optional();
/** One person's notices: read them, settle them, their choices (`../notifications/inbox-http.ts`). */
export const inboxAsk: SuiteMessage<InboxOp, unknown> = {
  name: "inbox.ask",
  from: ADMIN,
  changes: true,
  ask: z.discriminatedUnion("op", [
    z.object({ op: z.literal("list"), user: userId, limit: z.number().optional(), unread: z.boolean().optional(), before: z.string().nullish() }).strict(),
    z.object({ op: z.literal("read"), user: userId, ids }).strict(),
    z.object({ op: z.literal("clear"), user: userId, ids }).strict(),
    z.object({ op: z.literal("preferences"), user: userId }).strict(),
    z.object({ op: z.literal("applyPreferences"), user: userId, change: z.custom<unknown>((change) => change !== undefined) }).strict(),
  ]),
};

/** One person's day (`../contracts/today.ts`); Admin reads the answer item by item (`readTodayAnswer`). */
export const todayRead: SuiteMessage<z.infer<typeof todayAskSchema>, unknown> = { name: "today.read", from: ADMIN, ask: todayAskSchema };
/** Tick an item of it, or take that back. */
export const todayTick: SuiteMessage<TodayTick, TodayTicked> = { name: "today.tick", from: ADMIN, changes: true, ask: tickSchema, answer: tickedSchema };

/** What one person holds, as counts (`../contracts/hand-over.ts`). */
export const holdingsRead: SuiteMessage<{ person: string }, HoldingsAnswer> = {
  name: "holdings.read",
  from: ADMIN,
  ask: z.object({ person: userId }).strict(),
  answer: holdingsAnswerSchema,
};
/** Pass it to a colleague. */
export const holdingsMove: SuiteMessage<{ person: string; to: string; by: string | null }, HandOverAnswer> = {
  name: "holdings.move",
  from: ADMIN,
  changes: true,
  ask: z.object({ person: userId, to: userId, by: userId.nullable() }).strict(),
  answer: handOverAnswerSchema,
};

/** What is open to people outside (`../contracts/outside-shares.ts`). */
export const outsideSharesRead: SuiteMessage<Record<string, never>, OutsideSharesAnswer> = { name: "outside_shares.read", from: ADMIN, ask: nothing, answer: outsideSharesAnswerSchema };
/** Close one of them. */
export const outsideShareClose: SuiteMessage<OutsideShareStop, z.infer<typeof outsideShareStoppedSchema>> = {
  name: "outside_shares.stop",
  from: ADMIN,
  changes: true,
  ask: outsideShareStopSchema,
  answer: outsideShareStoppedSchema,
};

/** Who said no here (`../contracts/do-not-contact.ts`). */
export const doNotContactRead: SuiteMessage<Record<string, never>, DoNotContactAnswer> = { name: "do_not_contact.read", from: ADMIN, ask: nothing, answer: doNotContactAnswerSchema };

/** The app's version and whether a newer one is published (`../updates/suite-update.ts`). */
export const updateRead: SuiteMessage<Record<string, never>, UpdatesStatus> = { name: "update.read", from: ADMIN, ask: nothing };
/** Install the newest published build. It names none: the app installs what its own check offers. */
export const updateInstall: SuiteMessage<Record<string, never>, unknown> = { name: "update.install", from: ADMIN, changes: true, ask: nothing };
/** Restart the build that is running. */
export const updateRestart: SuiteMessage<Record<string, never>, unknown> = { name: "update.restart", from: ADMIN, changes: true, ask: nothing };
