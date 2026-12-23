/** What every app asks Admin, or tells it. What Admin asks them is `./admin-messages.ts`. */
import { z } from "zod/v4";
import { APP_IDS, type AppId } from "../contracts/events.ts";
import { mcpDirectivePageSchema, mcpEventBatchSchema, type McpDirectivePage, type McpEventBatch } from "../contracts/mcp-events.ts";
import type { PeopleProfiles } from "../contracts/people-profile.ts";
import { accessChangePageSchema, revocationCursorSchema, type AccessChangePage } from "../contracts/revocations.ts";
import { suiteSubscriptionAnswerSchema, suiteSubscriptionRequestSchema, type SuiteSubscriptionAnswer } from "../contracts/suite-event-subscribers.ts";
import { suiteEventBatchSchema, type SuiteEventBatch } from "../contracts/suite-events.ts";
import { SUITE_READ_REQUESTERS } from "../contracts/suite-graph.ts";
import type { WorkspaceProfile } from "../contracts/workspace-profile.ts";
import type { SuiteMessage } from "./message.ts";

const from: readonly AppId[] = APP_IDS.filter((app) => app !== "management");
const nothing = z.object({}).strict();
const externalUserId = z.string().min(1).max(200);

/** One page of who was given the app, and who lost it. */
const changesAsk = z.object({ since: revocationCursorSchema, limit: z.number().int().min(1).max(1000) }).strict();
export const accessChanges: SuiteMessage<z.infer<typeof changesAsk>, AccessChangePage> = { name: "access.changes", from, ask: changesAsk, answer: accessChangePageSchema };
/** The company's name, brand and address. */
export const workspaceRead: SuiteMessage<Record<string, never>, WorkspaceProfile> = { name: "workspace.read", from, ask: nothing };
/** The names and photos of the people who have the app. */
export const peopleRead: SuiteMessage<Record<string, never>, PeopleProfiles> = { name: "people.read", from, ask: nothing };

/** Which of its own users somebody is: by Admin's id for them, or by the sign-in they came with. */
const linkAsk = z.union([
  z.object({ identityId: z.string().min(1).max(64), externalUserId }).strict(),
  z.object({ provider: z.string().min(1).max(64), subject: z.string().min(1).max(255), externalUserId }).strict(),
]);
export type PersonLinkAsk = z.infer<typeof linkAsk>;
export const personLink: SuiteMessage<PersonLinkAsk, unknown> = { name: "person.link", from, changes: true, ask: linkAsk };

/** What happened in the app, for whoever follows it. */
export const eventsTell: SuiteMessage<SuiteEventBatch, unknown> = { name: "event.tell", from, changes: true, ask: suiteEventBatchSchema };
/** The kinds of event the app wants to hear. */
export const eventsFollow: SuiteMessage<z.infer<typeof suiteSubscriptionRequestSchema>, SuiteSubscriptionAnswer> = { name: "event.follow", from, changes: true, ask: suiteSubscriptionRequestSchema, answer: suiteSubscriptionAnswerSchema };

/** The assistant calls the app answered. */
export const toolCallsTell: SuiteMessage<McpEventBatch, unknown> = { name: "tool_call.tell", from, changes: true, ask: mcpEventBatchSchema };
/** What Admin switched off or on for assistants. */
const switchesAsk = z.object({ since: z.string().regex(/^\d{20}$/) }).strict();
export const toolSwitches: SuiteMessage<z.infer<typeof switchesAsk>, McpDirectivePage> = { name: "tool_switch.read", from, ask: switchesAsk, answer: mcpDirectivePageSchema };

/** Tokens to read other apps as one person. Admin reads the body itself, for the codes its readers know. */
export const readTokensMint: SuiteMessage<unknown, unknown> = { name: "read_token.mint", from: SUITE_READ_REQUESTERS, changes: true, ask: z.unknown() };
