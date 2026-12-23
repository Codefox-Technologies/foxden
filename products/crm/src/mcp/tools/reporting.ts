import type { CrmReadLayer } from "../server";
import { CALL_OUTCOME_KEY, jsonContent, periodDays, periodFrom, periodTo, withoutLongText } from "../tool-kit";
import { withUntrustedNote } from "../untrusted";
import { callDirection } from "@/db/schema";
import type { ToolServer as McpServer } from "../registry";
import { z } from "zod/v3";

export function registerReportingReads(server: McpServer, crm: CrmReadLayer): void {
  server.registerTool(
    "list_meetings",
    {
      title: "List meetings",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List Arctic-captured meetings over a look-back window, newest first; matched " +
        "to a contact or not. Each carries title, platform, attendees, matched " +
        "contacts, the summary TL;DR and the Arctic link; the AI notes and the " +
        "transcript only with includeTranscript (they are long; page small when you " +
        "ask for them). This is the one place meetings with unknown attendees surface " +
        "(they never create a contact, so they're not on any timeline). Returns " +
        "{ rows, total, … }: walk `offset` up in steps of `limit` until offset >= total.",
      inputSchema: {
        periodDays,
        from: periodFrom,
        to: periodTo,
        limit: z.number().int().min(1).max(100).optional().describe("Max meetings (default 25)"),
        offset: z.number().int().min(0).optional().describe("Meetings to skip, for the next page"),
        query: z.string().max(200).optional().describe("Free text over the whole meeting: title, attendees, notes, transcript"),
        includeTranscript: z
          .boolean()
          .optional()
          .describe("Also return each meeting's AI notes and full transcript (default false)"),
        linked: z
          .boolean()
          .optional()
          .describe(
            "true = only meetings matched to a CRM contact; false = only the unmatched " +
              "ones (the queue create_lead_from_meeting exists for). Omit for both.",
          ),
        platform: z
          .string()
          .optional()
          .describe("Arctic's platform string, e.g. \"zoom\", \"google_meet\", \"teams\"."),
      },
    },
    async ({ periodDays: p, from, to, limit, offset, query, linked, platform, includeTranscript }) => {
      const result = await crm.listMeetings({ periodDays: p, from, to, limit, offset, query, linked, platform });
      return withUntrustedNote(jsonContent(includeTranscript ? result : withoutLongText(result)));
    },
  );

  server.registerTool(
    "list_recent_calls",
    {
      title: "List recent calls",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the individual calls, newest first; every logged " +
        "dial except calls to or about a test record (set_test_record), including the " +
        "ones from numbers that match no contact (contactId null). " +
        "Each row: id, direction, number, contact, via (which of their numbers the call " +
        "reached: mobile, direct, hq or company; null when not known), outcome, connected (a conversation), talk time, the " +
        "agent, the recording URL and where transcription stands. The AI notes and the " +
        "transcript only with includeTranscript; get_call reads one call in full. " +
        "Returns { rows, total }: walk `offset` up in steps of `limit` until offset >= total.",
      inputSchema: {
        periodDays: z.number().int().min(1).max(365).optional().describe("Look-back window in days (default 30)"),
        from: periodFrom,
        to: periodTo,
        ownerId: z.string().optional().describe("One rep's calls (usr_…), from list_users"),
        outcome: CALL_OUTCOME_KEY().optional(),
        direction: z.enum(callDirection.enumValues).optional(),
        query: z.string().max(200).optional().describe("Free text over contact name, number, agent, notes and transcript"),
        limit: z.number().int().min(1).max(100).optional().describe("Max calls (default 25)"),
        offset: z.number().int().min(0).optional().describe("Calls to skip, for the next page"),
        includeTranscript: z
          .boolean()
          .optional()
          .describe("Also return each call's AI notes and transcript (default false)"),
      },
    },
    async ({ includeTranscript, ...args }) => {
      const result = await crm.listRecentCalls(args);
      return withUntrustedNote(jsonContent(includeTranscript ? result : withoutLongText(result)));
    },
  );
}
