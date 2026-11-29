import type { CrmReadLayer } from "../server";
import { clipTimelineRow, jsonContent } from "../tool-kit";
import { withUntrustedNote } from "../untrusted";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { FIND_SOURCES } from "@/modules/source-records/service";
import { z } from "zod/v3";

/** Timeline reads. */
export function registerTimelineReads(server: McpServer, crm: CrmReadLayer, hidden: ReadonlySet<string>): void {
  server.registerTool(
    "timeline",
    {
      title: "Activity timeline",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Read the activity timeline of a contact, deal or company, newest first: notes, " +
        "calls, meetings, emails and system events. Pass exactly one subject id. Long " +
        "bodies and transcripts are cut short in these rows; read a call in full with " +
        "get_call (the row's callId)" +
        (hidden.has("list_meetings") ? "" : " and a meeting's transcript with list_meetings (includeTranscript)") +
        ". For the next page pass the last row's occurredAt as `before`.",
      inputSchema: {
        contactId: z.string().optional().describe("Contact id (cnt_…), from list_contacts or search_records"),
        dealId: z.string().optional().describe("Deal id (dl_…), from list_deals or search_records"),
        companyId: z
          .string()
          .optional()
          .describe("Company id (cmp_…), from list_companies; includes its contacts' and deals' entries"),
        limit: z.number().int().min(1).max(200).optional().describe("Default 25"),
        before: z
          .string()
          .datetime({ offset: true })
          .optional()
          .describe("Only entries strictly older than this ISO timestamp; the last row's occurredAt"),
      },
    },
    async ({ contactId, dealId, companyId, limit, before }) => {
      const given = [contactId, dealId, companyId].filter(Boolean).length;
      if (given !== 1) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Pass exactly one of contactId, dealId or companyId (got ${given}).`,
            },
          ],
          isError: true as const,
        };
      }
      const rows = await crm.timeline({ contactId, dealId, companyId }, limit ?? 25, before);
      return withUntrustedNote(jsonContent(Array.isArray(rows) ? rows.map(clipTimelineRow) : rows));
    },
  );

  server.registerTool(
    "get_activity",
    {
      title: "Read one timeline entry in full",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Read one timeline entry (a note, an email, a call, a meeting or a system event) in full: the same row the timeline " +
        "returns, with its body and transcript uncut. The timeline cuts a body short, which can leave the one line that " +
        "matters in a long email unread. The id is a timeline row's id (act_...).",
      inputSchema: { id: z.string().min(1).max(80).describe("A timeline entry's id (act_...), from timeline") },
    },
    async ({ id }) => withUntrustedNote(jsonContent(await crm.getActivity(id))),
  );

  server.registerTool(
    "find_record_from_source",
    {
      title: "Find the record another app's item became",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Find the record Fennec filed for something another suite app made, by that app's own id: " +
        "source `arctic_meeting` with a meeting id gives the opportunity, lead, contact or company the " +
        "meeting was filed on; source `pampas_response` with a Pampas response id (rsp_...) gives the lead the " +
        "response became, else its person. Answers { found: false } while Fennec has not filed it yet (a minute " +
        "or two after the meeting or the submission), so try again shortly. Returns the record's kind and id and " +
        "the page path; read it with get_deal, get_lead, get_contact or get_company.",
      inputSchema: {
        source: z.enum(FIND_SOURCES).describe("Which kind of id this is: `arctic_meeting` or `pampas_response`"),
        id: z
          .string()
          .regex(/^[A-Za-z0-9_-]{1,120}$/)
          .describe("The other app's own id, from the link it sent: a meeting id, or a Pampas response id (rsp_...)"),
      },
    },
    async ({ source, id }) => jsonContent(await crm.findRecordFromSource(source, id)),
  );
}
