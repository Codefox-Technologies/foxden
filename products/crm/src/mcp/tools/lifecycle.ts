import { ToolInputError } from "../errors";
import type { CrmWriteLayer } from "../server";
import { PARTNER_KIND_KEY, customFieldsInput, jsonContent } from "../tool-kit";
import { BULK_LIMIT } from "@/modules/bulk/service";
import { STAGE_KEY } from "@/modules/leads/stage-roles";
import { MOVED_BY, NEXT_STEPS, SETTABLE_OUTCOMES } from "@/modules/meetings/rules";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";

/** Lifecycle writes (all-user): the delete, archive, revoke and disable buttons a member has in the UI. */
export function registerLifecycleWrites(server: McpServer, write: CrmWriteLayer): void {
  server.registerTool(
    "archive_contact",
    {
      title: "Archive contact",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Archive a contact: it drops out of lists and search, its history is kept. " +
        "Reversible with unarchive_contact. Pass confirm equal to contactId.",
      inputSchema: { contactId: z.string().describe("Contact id (cnt_…), from list_contacts or search_records") },
    },
    async (args) => jsonContent(await write.archiveContact(args)),
  );

  server.registerTool(
    "unarchive_contact",
    {
      title: "Unarchive contact",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Restore an archived contact to lists and search, with its history as it was; " +
        "the undo for archive_contact. Unarchiving a contact that is not archived changes nothing.",
      inputSchema: { contactId: z.string().describe("Contact id (cnt_…), from list_contacts or search_records") },
    },
    async (args) => jsonContent(await write.unarchiveContact(args)),
  );

  // Anselm: an off switch for the new-lead alerts; the team's is set_setting new_lead_alerts.
  server.registerTool(
    "set_my_alerts",
    {
      title: "Set my alerts",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Switch the key owner's own new-lead alerts on or off: the pop-up on their devices when a lead arrives, " +
        "an enquiry comes back or a partner refers somebody. Leave newLeads out to read them. Returns newLeads " +
        "(their own switch) and team (new_lead_alerts, which a manager sets with set_setting; off, nobody gets them). " +
        "Which channels alert at all is new_lead_alert_sources (set_setting, managers).",
      inputSchema: { newLeads: z.boolean().optional().describe("true to receive them, false to stop; omit to read") },
    },
    async (args) => jsonContent(await write.setMyAlerts(args)),
  );

  server.registerTool(
    "disqualify_partner_lead",
    {
      title: "Disqualify partnership lead",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Disqualify a partnership lead, with an optional reason. A converted lead " +
        "cannot be disqualified. Pass confirm equal to partnerLeadId.",
      inputSchema: {
        partnerLeadId: z.string().describe("Partnership lead id (plead_…), from list_partner_leads"),
        reason: z.string().max(2000).optional(),
      },
    },
    async (args) => jsonContent(await write.disqualifyPartnerLead(args)),
  );

  server.registerTool(
    "update_partner_lead",
    {
      title: "Update partnership lead",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Change a partnership lead's kind, nature of the partnership, its region, its owner or its own fields " +
        "(customFields, keys from list_fields partner_lead), as its page's Edit, owner menu and Fields card do. " +
        "Only the fields you pass change; an empty string clears one. The " +
        "person's own details are update_contact's.",
      inputSchema: {
        partnerLeadId: z.string().describe("Partnership lead id (plead_…), from list_partner_leads"),
        partnershipNature: z.string().max(5000).optional(),
        kind: PARTNER_KIND_KEY().optional(),
        location: z.string().max(200).optional(),
        ownerId: z.string().optional().describe('A user id (usr_…) from list_users, or "" for nobody'),
        customFields: customFieldsInput(),
      },
    },
    async (args) => jsonContent(await write.updatePartnerLead(args)),
  );

  server.registerTool(
    "advance_partner_lead_status",
    {
      title: "Move a partnership lead's stage",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Move a partnership lead between its working statuses (new and contacted out of the box, and any a " +
        "manager added: list_picklists partner_lead_status), as its page's stage journey does. Converted and " +
        "disqualified leads are terminal and refused, and so is moving to either: convert one with " +
        "convert_partner_lead, drop one with disqualify_partner_lead. Audited, and on the person's activity.",
      inputSchema: {
        partnerLeadId: z.string().describe("Partnership lead id (plead_…), from list_partner_leads"),
        to: z.string().min(1).max(40).describe("A working status key from list_picklists partner_lead_status"),
      },
    },
    async (args) => jsonContent(await write.advancePartnerLeadStatus(args)),
  );

  server.registerTool(
    "remove_partner_agreement_file",
    {
      title: "Remove partner agreement file",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Detach the uploaded signed-agreement file from a partner. The external " +
        "agreement link, if any, is untouched. Pass confirm equal to partnerId.",
      inputSchema: { partnerId: z.string().describe("Partner id (prt_…), from list_partners") },
    },
    async (args) => jsonContent(await write.removePartnerAgreementFile(args)),
  );

  server.registerTool(
    "revoke_mcp_key",
    {
      title: "Revoke my API key",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Revoke one of YOUR OWN API keys (the browser extension's credential) by id (Settings -> API keys). Another " +
        "user's key, or one already revoked, revokes nothing ({ ok: false }). " +
        "Pass confirm equal to keyId.",
      inputSchema: { keyId: z.string().describe("Your API key id (mak_…), from list_my_mcp_keys") },
    },
    async (args) => jsonContent(await write.revokeMcpKey(args)),
  );

  server.registerTool(
    "list_my_mcp_keys",
    {
      title: "List my API keys",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List YOUR OWN API keys (the browser extension's credential), newest first, as Settings -> API keys shows them: " +
        "id, label, the visible prefix, when each was created and last used, and when it " +
        "was revoked (null while active). Never the key itself: that is shown once, when " +
        "it is minted. The ids are what revoke_mcp_key takes.",
      inputSchema: {},
    },
    async () => jsonContent(await write.listMyMcpKeys()),
  );

  server.registerTool(
    "disconnect_google",
    {
      title: "Disconnect my Google account",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Remove YOUR Google connection (Gmail sync); the same as Disconnect in " +
        'settings. Pass confirm equal to "disconnect_google".',
      inputSchema: {},
    },
    async () => jsonContent(await write.disconnectGoogle()),
  );

  server.registerTool(
    "disconnect_microsoft",
    {
      title: "Disconnect my Microsoft 365 account",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Remove YOUR Microsoft 365 connection (Outlook mail and calendar sync), the same as Disconnect in " +
        'settings. What it already synced stays on the timelines. Pass confirm equal to "disconnect_microsoft".',
      inputSchema: {},
    },
    async () => jsonContent(await write.disconnectMicrosoft()),
  );

  server.registerTool(
    "fill_contact_photos",
    {
      title: "Import contact photos from my directory",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      description:
        "Fill the photo of up to 500 contacts who have an email and no photo, from the directory of YOUR connected Google " +
        "or Microsoft 365 account, the same as Import contact photos in settings. A directory holds your own organisation, " +
        "so most outside contacts stay as they are, and a photo already there is never replaced. Returns updated, connected " +
        "(false when you have connected neither) and note: reconnect means the connection predates this and has to be made " +
        "again in settings; no_directory means sample data, which has none.",
      inputSchema: {},
    },
    async () => jsonContent(await write.fillContactPhotos()),
  );

  server.registerTool(
    "assign_leads",
    {
      title: "Assign leads",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        `Assign up to ${BULK_LIMIT} leads to one rep at once, or pass ownerId=null to return them to the shared ` +
        "inbox: the list's Assign to… on a selection (pass one id for a single lead). Each lead is assigned on its own, so one " +
        "that is refused is left as it was and the rest still change. Returns how many were assigned and refused, " +
        "with each refusal's reason once.",
      inputSchema: {
        leadIds: z.array(z.string()).min(1).max(BULK_LIMIT).describe("Lead ids (lead_…), from list_leads"),
        ownerId: z.string().nullable().describe("Owning user id (usr_…) from list_users, or null to unassign"),
      },
    },
    async (args) => jsonContent(await write.assignLeads(args)),
  );

  server.registerTool(
    "advance_leads_status",
    {
      title: "Advance leads status",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        `Move up to ${BULK_LIMIT} leads to one working stage at once: the list's Move to stage… on a selection. ` +
        "Each lead moves as advance_lead_status would, on its own, with the stage's required fields; a lead that is " +
        "refused (converted, disqualified, parked, a required field blank) is left where it was and the rest still " +
        "move. A move back is recorded as unanswered, and no Sat meeting is written: for the meeting-held stage with " +
        "the day it happened, use advance_lead_status per lead. Returns how many moved and were refused, with each " +
        "refusal's reason once.",
      inputSchema: {
        leadIds: z.array(z.string()).min(1).max(BULK_LIMIT).describe("Lead ids (lead_…), from list_leads"),
        to: z.string().min(1).max(40).describe("The working stage's key, from list_lead_stages"),
      },
    },
    async (args) => jsonContent(await write.advanceLeadsStatus(args)),
  );

  server.registerTool(
    "advance_lead_status",
    {
      title: "Advance lead status",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Move a lead between its working stages, in the order list_lead_stages gives them " +
        "with their keys and this instance's words. By role: attempted is we called, emailed or " +
        "messaged and nobody has spoken or replied yet; reached is a real two-way exchange. " +
        "The converted and disqualified stages are terminal, and the parked one is outside the " +
        "working stages: all three are refused (a parked lead comes back when a meeting is booked: " +
        "add_lead_meeting). " +
        "To the meeting-held stage, send meetingHappenedAt, the day the meeting " +
        "happened: it records that meeting as Sat (the lead's meeting that day, else a new " +
        "one), so the company counts as sat on that date. A lead that already has a Sat meeting " +
        "is refused another day: it has had its meeting. Without it the lead moves and the " +
        "Meetings Sat report counts the move, but no Sat meeting and no sat milestone row are " +
        "written, so the funnel does not count the company as sat. On a move back to " +
        "an earlier stage, say whether the move that took the lead further was a mistake " +
        "(earlierMoveWasMistake); left out, the move is recorded as unanswered. true also takes " +
        "back the Sat meeting a move into the meeting-held stage recorded.",
      inputSchema: {
        leadId: z.string().describe("Lead id (lead_…), from list_leads"),
        to: z.string().min(1).max(40).describe("The working stage's key, from list_lead_stages"),
        earlierMoveWasMistake: z
          .boolean()
          .optional()
          .describe(
            "Only on a move back: true when the lead never really got further (a mistaken move), " +
              "false when it did and has slipped back. Ignored on a move forward",
          ),
        meetingHappenedAt: z
          .string()
          .optional()
          .describe(
            "Only with a move to the meeting-held stage: the day the meeting happened, YYYY-MM-DD " +
              "(or YYYY-MM-DDTHH:MM, or ISO with an offset); not in the future",
          ),
      },
    },
    async (args) => jsonContent(await write.advanceLeadStatus(args)),
  );

  server.registerTool(
    "log_outreach",
    {
      title: "Log outreach",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      description:
        "Log a call, an email, a message or a note on a lead, on any channel on the instance's list " +
        "(list_picklists outreach_channel), the same as Log activity on the lead page. Stored on the person's " +
        "timeline with the channel. linkedin: a message or connection request we sent (direction \"sent\", the " +
        "default) or their reply (\"reply\"); a message sent moves a lead at the start stage to the attempted one, a " +
        "reply to the reached one. call: outcome is required, a call_outcome key offered at the lead's stage; the " +
        "call lands in the call log and moves the lead as any call does. email: an email we sent, moving the lead " +
        "to the attempted stage. Any other channel is a note under its name and moves nothing. Forward only: a " +
        "lead at the meeting-booked stage or later, parked, converted or disqualified keeps its stage. Only for " +
        "what really happened; a note of your own is add_note. Returns whether the lead moved.",
      inputSchema: {
        leadId: z.string().describe("Lead id (lead_…), from list_leads"),
        channel: z.string().min(1).max(40).describe("A channel's key from list_picklists outreach_channel, e.g. linkedin, call, email"),
        direction: z.enum(["sent", "reply"]).optional().describe('LinkedIn only. "sent" (default): we messaged them; "reply": they answered'),
        note: z.string().max(20_000).optional().describe("What happened or what the message said; required except on linkedin"),
        outcome: z
          .string()
          .max(200)
          .optional()
          .describe("On a call, required: its call_outcome key (list_picklists call_outcome). On another channel, a few words, optional"),
        occurredAt: z
          .string()
          .min(1)
          .optional()
          .describe(
            "When it was sent, not in the future; default now. YYYY-MM-DD is the start of that business " +
              "day, YYYY-MM-DDTHH:MM is on the business clock (list_settings business_timezone), or an ISO " +
              "timestamp with an offset",
          ),
      },
    },
    async (args) => jsonContent(await write.logOutreach(args)),
  );

  server.registerTool(
    "disqualify_lead",
    {
      title: "Disqualify lead",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Disqualify (drop out) a working lead or one in nurture, with an optional " +
        "structured reason code and a free-text note. A converted lead cannot be " +
        "disqualified. Fennec keeps the stage the lead had reached, from the milestone log " +
        "(get_lead's droppedAfterStep). At the meeting-booked stage, ask whether the discovery " +
        "happened: if it did, send discoveryHappenedAt and the meeting is recorded as Sat " +
        "on that day first, so the company counts as sat and the stage reached reads " +
        "discovery_sat. discoveryHappenedAt is never required, and is refused on a lead " +
        "at any other stage.",
      inputSchema: {
        leadId: z.string().describe("Lead id (lead_…), from list_leads"),
        reasonCode: z.string().max(40).optional().describe("Why: a disqualify_reason key from list_picklists"),
        reason: z.string().max(2000).optional().describe("Free-text detail"),
        discoveryHappenedAt: z
          .string()
          .optional()
          .describe(
            "Only at the meeting-booked stage, when the discovery did happen: the day it happened, " +
              "YYYY-MM-DD (or YYYY-MM-DDTHH:MM, or ISO with an offset); not in the future",
          ),
      },
    },
    async (args) => jsonContent(await write.disqualifyLead(args)),
  );

  server.registerTool(
    "reopen_lead",
    {
      title: "Reopen lead",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      description:
        "Put a disqualified lead back to work when its loss was about contact data or reach, once a way to " +
        "the person (or another person) is found: a wrong number, no mobile, a switchboard-only " +
        "contact, nobody reached, the person left. Its disqualify reason must have the role reopens " +
        "(list_picklists disqualify_reason; a manager sets it with set_picklist_option), and a lead with " +
        "no reason reads as other. Refused for any other reason, a decision about the company, " +
        "and for a contact flagged do-not-call " +
        "(create a new contact instead). The old disqualification stays in the lead's history " +
        "(lead_stage_history, the timeline). Returns the lead's new status and owner; assign_leads " +
        "it to the rep who will call.",
      inputSchema: {
        leadId: z.string().describe("Lead id (lead_…), from list_leads"),
        reason: z.string().min(1).max(2000).describe("What changed: the new number or person, and where it came from"),
        to: z
          .enum([STAGE_KEY.start, STAGE_KEY.attempted, STAGE_KEY.reached])
          .optional()
          .describe("The stage it goes back to (a key from list_lead_stages, the start, attempted or reached one); the start stage when left out"),
      },
    },
    async (args) => jsonContent(await write.reopenLead(args)),
  );

  server.registerTool(
    "add_lead_meeting",
    {
      title: "Add lead meeting",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        // Each call books another meeting.
        idempotentHint: false,
        openWorldHint: false,
      },
      description:
        "Add a discovery meeting to a lead by hand, as Add meeting in its Meetings box: when " +
        "it starts and the day it was agreed. It counts as a booked discovery from that day, " +
        "and a lead at the start, attempted or reached stage moves to the meeting-booked one. Booking " +
        "it closes the lead's open \"Rebook the meeting\" task. Converted and disqualified leads are " +
        "refused. Times without an offset are on the business clock. Returns { meetingId }. " +
        "A parked lead comes back to the meeting-booked stage, and its open Come back to this lead " +
        "task is closed.",
      inputSchema: {
        leadId: z.string().describe("Lead id (lead_…), from list_leads"),
        scheduledAt: z.string().describe("When the meeting starts: YYYY-MM-DDTHH:MM, or ISO with an offset"),
        bookedAt: z.string().describe("The day the meeting was agreed: YYYY-MM-DD; not in the future"),
      },
    },
    async (args) => jsonContent(await write.addLeadMeeting(args)),
  );

  server.registerTool(
    "set_meeting_outcome",
    {
      title: "Set meeting outcome",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Record what happened at a discovery meeting (from list_lead_meetings), or confirm " +
        "Fennec's suggestion. sat and no_show are refused until the meeting has started. " +
        "sat: the lead moves to the meeting-held stage dated at the meeting's " +
        "start, and the company counts as sat. no_show or cancelled: the lead stays at the " +
        "meeting-booked stage and nextStep is required: rebook (one \"Rebook the meeting\" task for the " +
        "lead's owner, closed when the next meeting is booked; none if one already is), " +
        "nurture (the lead moves to " +
        "the parked stage; reason required, comeBackAt optional raises a task for the owner that day) " +
        "or drop_out (the lead is disqualified; reasonCode required, reason optional); nurture is refused while " +
        "the parked stage is archived (list_lead_meetings' nextSteps). drop_out " +
        "takes the lead out of the queue for good: confirm with your user, then send confirm " +
        "repeating the meetingId (refused without it). " +
        "Offer the meeting's nextStepDefault first. A converted or disqualified lead takes no " +
        "nextStep. rescheduled: the lead stays at the meeting-booked stage " +
        "and newScheduledAt becomes a new upcoming meeting (newBookedAt, default now, is when " +
        "it was agreed; movedBy says who asked). When the prospect moves it and " +
        "nextStepDefault is nurture, it is the lead's second miss and nextStep is required: " +
        "rebook keeps the new date; nurture or drop_out book no new meeting (one the calendar " +
        "already booked stays), also when confirming a reschedule the calendar suggested. A meeting already " +
        "rescheduled keeps its new meeting: to move it again, reschedule that meeting. " +
        "Changing an earlier outcome re-works the " +
        "meeting's milestone rows. Returns { ok, rescheduledToId, rebookTaskId }.",
      inputSchema: {
        meetingId: z.string().describe("Meeting id (mtg_…), from list_lead_meetings"),
        outcome: z.enum(SETTABLE_OUTCOMES),
        nextStep: z
          .enum(NEXT_STEPS)
          .optional()
          .describe("Required for no_show, cancelled and the prospect's second reschedule; refused otherwise"),
        reason: z.string().max(2000).optional().describe("nurture: why (required); drop_out: a note"),
        reasonCode: z.string().max(40).optional().describe("drop_out: why the lead drops out, a disqualify_reason key from list_picklists (required)"),
        comeBackAt: z.string().optional().describe("nurture: the day to come back to the lead, YYYY-MM-DD"),
        newScheduledAt: z
          .string()
          .optional()
          .describe("rescheduled: the new start, YYYY-MM-DDTHH:MM or ISO with an offset (not with nurture or drop_out)"),
        newBookedAt: z.string().optional().describe("rescheduled: the day the new date was agreed (default now)"),
        movedBy: z.enum(MOVED_BY).optional().describe("rescheduled: who asked to move it"),
        confirm: z
          .string()
          .optional()
          .describe("drop_out only: repeat the meetingId to confirm disqualifying the lead"),
      },
    },
    async ({ confirm, ...args }) => {
      // Drop out disqualifies the lead, as disqualify_lead does, so it alone is
      // gated; every other outcome saves as it is.
      if (args.nextStep === "drop_out" && confirm !== args.meetingId) {
        throw new ToolInputError(
          `drop_out disqualifies the lead: call again with confirm set to "${args.meetingId}".`,
        );
      }
      return jsonContent(await write.setMeetingOutcome(args));
    },
  );

  server.registerTool(
    "remove_lead_meeting",
    {
      title: "Remove lead meeting",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      description:
        "Remove a discovery meeting added by mistake (the wrong date or the wrong lead), from " +
        "list_lead_meetings. Only an upcoming or not recorded meeting with no outcome recorded " +
        "by a person, and that no recorded reschedule points to, can be removed (a suggested " +
        "reschedule to it is taken back); record an outcome on any other. " +
        "The booked discovery it proved, and the earlier steps that filled in, stop counting. " +
        "The lead's stage is left where it is: move it back with advance_lead_status if this " +
        "meeting was what booked it. A lead this meeting brought out of nurture goes back to " +
        "nurture, its come-back task open again. Audited discovery_meeting.removed. Returns { ok }.",
      inputSchema: {
        meetingId: z.string().describe("Meeting id (mtg_…), from list_lead_meetings"),
      },
    },
    async (args) => jsonContent(await write.removeLeadMeeting(args)),
  );

  server.registerTool(
    "delete_lead",
    {
      title: "Delete a lead",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Delete a lead permanently: for a bad capture or a test record (disqualify only " +
        "marks it dead and keeps it in the list). Also removes the person when this lead was " +
        "the only thing holding them: never when they have a deal or a partner record. Calls " +
        "keep their history (the dial counts survive). A CONVERTED lead is refused; it has an " +
        "Opportunity. Audited as lead.deleted.",
      inputSchema: { leadId: z.string().describe("Lead id (lead_…), from list_leads") },
    },
    async (args) => jsonContent(await write.deleteLead(args)),
  );

  server.registerTool(
    "qualify_lead",
    {
      title: "Qualify lead into a deal",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Convert a lead (from a stage that converts: list_lead_stages' converts) into a pipeline deal. " +
        "The contact comes from the lead itself. One opportunity per company: when the lead's company (or " +
        "person) already has an open opportunity, send its `dealId` to put this person on it (as " +
        "add_deal_contact does: converted onto it, the pipeline still counts one) or `newOpportunity: true` " +
        "for a separate deal; with neither, the call is refused and names the open ones. get_lead's " +
        "`convertChoices` lists them, with the other open leads who sat the same discovery meeting, which " +
        "`withLeadIds` brings onto the same opportunity in the same call. `title` is needed only for a new " +
        "opportunity, which goes in `pipelineId`, else the default pipeline (list_settings default_pipeline), as the " +
        "convert form preselects it. The lead's own fields carry over: each of its custom values fills the " +
        "opportunity's and the contact's field with the same key and type where that one is blank (the lead keeps " +
        "them all); `customFields` sets the opportunity's own on top. Returns `dealId` and `joined` (true when it joined one).",
      inputSchema: {
        leadId: z.string().describe("Lead id (lead_…), from list_leads"),
        title: z.string().min(1).max(300).optional().describe("Deal title, for a new opportunity"),
        pipelineId: z.string().optional().describe("Target pipeline id (pip_…), from list_pipelines, for a new opportunity; omitted, the default pipeline"),
        stageId: z.string().optional().describe("Target stage id (stg_…) from list_pipelines; defaults to the pipeline's first"),
        value: z.string().max(30).optional().describe('Amount like "12 500.50"'),
        currency: z.string().max(3).optional().describe("Currency code; omit for the workspace default (Settings -> Currencies)"),
        ownerId: z.string().optional().describe("User id (usr_…), from list_users"),
        expectedClose: z.string().optional().describe("YYYY-MM-DD"),
        dealId: z
          .string()
          .optional()
          .describe("An open opportunity (dl_…) at the lead's company or person to join instead, from get_lead's convertChoices"),
        newOpportunity: z
          .boolean()
          .optional()
          .describe("true: create a separate opportunity even though the company already has an open one"),
        withLeadIds: z
          .array(z.string())
          .max(50)
          .optional()
          .describe("Other open leads at the company (lead_…) to put on the same opportunity, from get_lead's convertChoices.meetingMates"),
        customFields: customFieldsInput(),
      },
    },
    async (args) => jsonContent(await write.qualifyLead(args)),
  );
}
