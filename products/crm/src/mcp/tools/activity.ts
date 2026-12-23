import type { CrmWriteLayer } from "../server";
import { jsonContent } from "../tool-kit";
import type { ToolServer as McpServer } from "../registry";
import { z } from "zod/v3";

export function registerActivityAndTaskWrites(server: McpServer, write: CrmWriteLayer, hidden: ReadonlySet<string>): void {
  server.registerTool(
    "add_note",
    {
      title: "Add note",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      description:
        "Log a note on a contact's, a deal's or a company's timeline. Pass a contactId, a dealId " +
        "or a companyId (dealId wins as the subject, then contactId). As the timeline's composer does, it can log a " +
        "meeting or a call summary instead (kind), with participants, durationMinutes and outcomeSummary, and make a " +
        "follow-up task for you (followUpTitle, due followUpDays working days from now, 1 by default).",
      inputSchema: {
        contactId: z.string().optional().describe("Contact id (cnt_…), from list_contacts or search_records"),
        dealId: z.string().optional().describe("Deal id (dl_…), from list_deals or search_records"),
        companyId: z.string().optional().describe("Company id (cmp_…), from list_companies or search_records"),
        body: z.string().min(1).max(10_000),
        kind: z.enum(["note", "meeting", "call"]).optional().describe("What it logs: a note (the default), a meeting or a call summary"),
        participants: z.string().max(500).optional().describe("Who took part, comma-separated"),
        durationMinutes: z.number().int().min(0).max(24 * 60).optional().describe("How long it lasted, in minutes"),
        outcomeSummary: z.string().max(2000).optional().describe("How it ended, in a sentence"),
        followUpTitle: z.string().max(300).optional().describe("Make a follow-up task for you with this title"),
        followUpDays: z.number().int().min(0).max(90).optional().describe("The follow-up's due date, in working days from now"),
      },
    },
    async (args) => jsonContent(await write.addNote(args)),
  );

  server.registerTool(
    "create_task",
    {
      title: "Create task",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      description:
        "Create a follow-up task, optionally attached to a contact, deal, partner or company, " +
        "with an optional due date and outreach kind (call/email). The task is owned " +
        "by the caller unless ownerId names another active user (list_users): give the rep " +
        "it is for, so it shows in their Tasks list and they get the reminder pop-ups. The " +
        "result names the owner.",
      inputSchema: {
        title: z.string().min(1).max(300),
        body: z.string().max(4000).optional(),
        contactId: z.string().optional().describe("Contact id (cnt_…), from list_contacts or search_records"),
        dealId: z.string().optional().describe("Deal id (dl_…), from list_deals or search_records"),
        partnerId: z
          .string()
          .optional()
          .describe(`Partner id (prt_…)${hidden.has("list_partners") ? "" : ", from list_partners"}`),
        companyId: z
          .string()
          .optional()
          .describe("Company id (cmp_…), from list_companies: the company's own task, when no contact or deal is named"),
        kind: z.enum(["call", "email"]).optional().describe("Outreach type for a human task"),
        dueAt: z
          .string()
          .optional()
          .describe(
            "When it is due: 2026-08-01T09:00 is 09:00 on the business clock (list_settings business_timezone), " +
              "a bare 2026-08-01 is close of business that day, and an explicit offset (…Z, …+02:00) is honoured",
          ),
        ownerId: z
          .string()
          .optional()
          .describe("Owning user id (usr_…), from list_users: the person who should do it. Left out, the task is yours"),
      },
    },
    async (args) => jsonContent(await write.createTask(args)),
  );

  server.registerTool(
    "prepare_deal_paper",
    {
      title: "Prepare a deal agreement",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      description:
        "Ask for a deal's document of one of its pipeline's agreement kinds (list_paper_kinds) to be drawn in Corsac as an UNSENT draft, the same " +
        "thing the stage rules do on their own; for a deal that predates " +
        "them, or again after a failure or after the draft was deleted in Corsac. " +
        "Refused while the deal already has one in any other state: a new draft never " +
        "replaces one that is waiting, sent or signed. Async: the worker draws it " +
        "within seconds; read the result with list_deal_paper.",
      inputSchema: {
        dealId: z.string().describe("Deal id (dl_…), from list_deals or search_records"),
        kind: z.string().regex(/^[a-z0-9][a-z0-9_]{0,39}$/).describe("An agreement kind's key from list_paper_kinds, such as nda"),
      },
    },
    async (args) => jsonContent(await write.prepareDealPaper(args)),
  );

  server.registerTool(
    "resolve_stage_proposal",
    {
      title: "Resolve stage proposal",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Decide a stage a rule proposed (find it with list_stage_proposals). " +
        "`confirm` makes the move through the ordinary stage change; every guard it " +
        "has refuses here too, word for word, and for a won stage takes " +
        "`agreedStartDate` (YYYY-MM-DD, the day work starts; stored as 09:00 business " +
        "time), required when the Pulse handoff is configured unless the deal already " +
        "has one; with Pulse configured, the win then goes to Pulse. If the move is refused, nothing changes, " +
        "the date included. `dismiss` leaves the deal where it is, keeps the signed closing agreement " +
        "on its timeline, and the proposal is never made again.",
      inputSchema: {
        proposalId: z.string().describe("Proposal id (sprp_…), from list_stage_proposals"),
        decision: z.enum(["confirm", "dismiss"]),
        agreedStartDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe("YYYY-MM-DD; confirm only"),
      },
    },
    async (args) => jsonContent(await write.resolveStageProposal(args)),
  );

  server.registerTool(
    "send_deal_paper",
    {
      title: "Send a deal agreement",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
      description:
        "Send a deal's prepared document (an agreement kind, list_paper_kinds) for signature. Corsac emails every signer " +
        "their invitation, and the draft can no longer be edited. The same as pressing " +
        "Send on the deal page, and the only way an agreement this feature prepared ever " +
        "leaves: nothing is sent automatically. Corsac is asked first what state the " +
        "draft is really in; a draft already sent from Corsac, or whose purpose/scope " +
        "line was emptied there, is refused with the reason. Completes the deal's " +
        "'send it' task and logs the send on the timeline.",
      inputSchema: {
        dealId: z.string().describe("Deal id (dl_…), from list_deals or search_records"),
        kind: z.string().regex(/^[a-z0-9][a-z0-9_]{0,39}$/).describe("An agreement kind's key from list_paper_kinds, such as nda"),
      },
    },
    async (args) => jsonContent(await write.sendDealPaper(args)),
  );

  server.registerTool(
    "set_deal_paper_subject",
    {
      title: "Rewrite a deal agreement's purpose line",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      description:
        "Replace the purpose (or scope) line of a deal's unsent document " +
        "with your own one sentence. Corsac cannot change a box on a draft, so the draft " +
        "is drawn again with the new line and the old draft is deleted in Corsac; only " +
        "while it is an unsent draft; a sent document is never replaced. The line the " +
        "model drew is kept for comparison, so edits before sending stay measurable " +
        "(list_deal_paper).",
      inputSchema: {
        dealId: z.string().describe("Deal id (dl_…), from list_deals or search_records"),
        kind: z.string().regex(/^[a-z0-9][a-z0-9_]{0,39}$/).describe("An agreement kind's key from list_paper_kinds, such as nda"),
        subject: z.string().min(1).max(300).describe("One sentence: the subject matter only"),
      },
    },
    async (args) => jsonContent(await write.setDealPaperSubject(args)),
  );

  server.registerTool(
    "complete_task",
    {
      title: "Complete task",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Mark a task done, as its owner would; it leaves the open list and its reminders " +
        "stop. Completing a task that is already done changes nothing. Find the id with list_tasks.",
      inputSchema: { taskId: z.string().describe("Task id (tsk_…), from list_tasks") },
    },
    async (args) => jsonContent(await write.completeTask(args)),
  );

  server.registerTool(
    "set_task_status",
    {
      title: "Reopen or dismiss a task",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "open puts a done or dismissed task back on the lists with its original due date; dismissed takes an " +
        "open one off the lists without doing it, its history kept. complete_task finishes one. ok is false when it was already in that state.",
      inputSchema: {
        taskId: z.string().describe("Task id (tsk_…), from list_tasks"),
        status: z.enum(["open", "dismissed"]),
      },
    },
    async ({ taskId, status }) => {
      if (status === "dismissed") return jsonContent(await write.dismissTask({ taskId }));
      const reopened = await write.reopenTask({ taskId });
      return jsonContent(reopened.ok ? reopened : await write.restoreTask({ taskId }));
    },
  );

  server.registerTool(
    "update_task",
    {
      title: "Update task",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Change a task's title, notes, due date or owner, as its page's Edit does; send only what " +
        "changes. A new due date earns its reminders and overdue alert again. A first-response " +
        "task's due date is the SLA's and is refused. Returns { ok, changed } or { ok: false, error }; " +
        "get_task shows the change in the history.",
      inputSchema: {
        taskId: z.string().describe("Task id (tsk_…), from list_tasks"),
        title: z.string().min(1).max(300).optional(),
        body: z.string().max(4000).nullable().optional().describe("The notes; null or empty clears them"),
        dueAt: z
          .string()
          .nullable()
          .optional()
          .describe(
            "2026-08-01T09:00 is 09:00 on the business clock (list_settings business_timezone), a bare " +
              "2026-08-01 is close of business that day, an explicit offset is honoured; null clears it",
          ),
        ownerId: z.string().nullable().optional().describe("Owning user id (usr_…), from list_users; null leaves it unassigned"),
      },
    },
    async (args) => jsonContent(await write.updateTask(args)),
  );

  server.registerTool(
    "send_follow_up",
    {
      title: "Send the follow-up to a meeting",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      description:
        "Email somebody what a meeting with them agreed, as Write the follow-up on the Agreed in meetings card does: the " +
        "message is yours to write, and answers come to you. The mail is on the record's timeline and the meeting says it was " +
        "followed up. Only somebody on the opportunity (dealId), else the person themselves, and only a meeting that agreed " +
        "something. A second one for a meeting is refused unless again is true.",
      inputSchema: {
        meetingId: z.string().max(120).describe("Arctic's meeting id (recallMeetingId on the meeting's entry in get_deal or get_lead)"),
        contactId: z.string().describe("Who gets it (cnt_…): the person who approves it reads their name"),
        dealId: z.string().optional().describe("The opportunity the meeting is on; leave out for somebody still a lead"),
        subject: z.string().max(200).optional().describe("A short standard one when left out"),
        message: z.string().max(10_000).describe("The whole message, greeting and sign-off included. Leave out what is only for the team"),
        again: z.boolean().optional().describe("Send although one was already sent"),
      },
    },
    async (args) => jsonContent(await write.sendFollowUp(args)),
  );

  server.registerTool(
    "send_rebook_email",
    {
      title: "Send a rebook task's prepared email",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      description:
        "Send the prepared rebook message to the person on a rebook task (slaKind rebook), as its " +
        "Rebook button does: the brand's \"rebook\" template goes out through the normal outbox, so " +
        "this emails the customer. Refused, with the reason, when the task is not a rebook, is done, " +
        "the person has no lead being worked, no address or unsubscribed, or the template is missing.",
      inputSchema: { taskId: z.string().describe("Task id (tsk_…) of a rebook task, from list_tasks") },
    },
    async (args) => jsonContent(await write.sendRebookEmail(args)),
  );

  server.registerTool(
    "start_call",
    {
      title: "Click-to-call a contact via CloudTalk",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      description:
        "Ring the calling user's CloudTalk phone and, once they answer, dial the " +
        "contact and bridge them (CloudTalk Make Call API). A contact holds up to three " +
        "numbers (get_contact shows them): phone = their mobile, directPhone = their direct " +
        "line, hqPhone = the company's HQ / switchboard. Pick one with field, or pass number " +
        "and it must be one of those three (compared as E.164); with both, they must be the " +
        "same number. Nothing named dials the mobile. Only numbers on the record are ever " +
        "dialled, and a Do-Not-Call contact refuses every number. Returns { ok:true, dialled: " +
        "{ field, number } } (number in E.164) or { ok:false, reason } where reason is " +
        "do_not_call / number_not_on_record / field_number_mismatch / no_number (that field " +
        "is empty) / invalid_number / no_agent (caller has no CloudTalk agent id) / " +
        "not_configured / agent_offline / agent_busy / rate_limited / error. Any other " +
        "argument is refused, so a misspelt one never rings the mobile instead.",
      // Strict, unlike the other tools: an unknown key is otherwise stripped, and a number passed as
      // `phoneNumber` would be dropped and the mobile rung.
      inputSchema: z
        .object(
          {
            contactId: z.string().describe("Contact id (cnt_…), from list_contacts or search_records"),
            field: z
              .enum(["phone", "directPhone", "hqPhone"])
              .optional()
              .describe("Which number to dial: phone = mobile (the default), directPhone = direct line, hqPhone = HQ / switchboard"),
            number: z
              .string()
              .max(40)
              .optional()
              .describe("The number to dial, in any format; it must be one of the contact's phone, directPhone or hqPhone"),
          },
          {
            errorMap: (issue, ctx) =>
              issue.code === "unrecognized_keys"
                ? {
                    message: `Unknown argument ${issue.keys.join(", ")}: start_call takes contactId, field (phone | directPhone | hqPhone) and number. Nothing was dialled.`,
                  }
                : { message: ctx.defaultError },
          },
        )
        .strict(),
    },
    async (args) => jsonContent(await write.startCall(args)),
  );
}

export function registerActivityFeedTools(server: McpServer, write: CrmWriteLayer): void {
  // Per caller: `mine` always; `team` requires admin, and the binding coerces a non-admin's back to their
  // own feed.
  server.registerTool(
    "list_activity",
    {
      title: "List activity",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the audit-event feed, newest first. scope 'mine' (default) = your own actions; 'team' = everyone " +
        "(managers only: anyone else is quietly scoped back to their own). Filters: action, " +
        "entityType, actorUserId (team only), from/to (ISO datetime), limit; page with offset.",
      inputSchema: {
        scope: z.enum(["mine", "team"]).optional(),
        action: z.string().optional(),
        entityType: z.string().optional(),
        actorUserId: z.string().optional().describe("Only this person's actions (usr_…), from list_users"),
        from: z.string().optional().describe("From this date or time; a bare date or no offset is the business clock's"),
        to: z.string().optional().describe("Up to this date or time; a bare date runs to the end of that business day"),
        limit: z.number().int().min(1).max(500).optional().describe("Default 200"),
        offset: z.number().int().min(0).optional().describe("Rows to skip, for the next page"),
      },
    },
    async (args) => jsonContent(await write.listActivity(args)),
  );

  server.registerTool(
    "mark_opportunity_milestone",
    {
      title: "Mark an opportunity milestone",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        // Every call is its own proof row: a second call writes a second row, though the step still counts from
        // its earliest date.
        idempotentHint: false,
        openWorldHint: false,
      },
      description:
        "Mark a step an opportunity reached, dated when it happened, as the buttons in the " +
        "opportunity page's Milestones box do: one of its pipeline's steps (list_milestone_steps). " +
        "For a document on the client's own template or made outside Fennec: an agreement sent and signed " +
        "through Fennec records itself. A <kind>_signed step also counts its <kind>_sent step where " +
        "the pipeline lists both (a filled-in row). Each call writes one row (proof " +
        "manual) to the milestone log, read with list_milestones; marking a step twice keeps " +
        "both rows and the step counts from the earlier date. A date in the future is refused. " +
        "A wrong entry is voided with void_milestone (managers). Returns { id }, the row's id. Audited.",
      inputSchema: {
        dealId: z.string().min(1).describe("Opportunity id (dl_…), from list_deals or search_records"),
        step: z.string().min(1).max(40).describe("The step it reached: a key from list_milestone_steps for the opportunity's pipeline"),
        happenedAt: z
          .string()
          .min(1)
          .describe(
            "When it happened: YYYY-MM-DD is the start of that business day, YYYY-MM-DDTHH:MM is on the " +
              "business clock (list_settings business_timezone), or an ISO timestamp with an offset",
          ),
      },
    },
    async (args) => jsonContent(await write.markOpportunityMilestone(args)),
  );
}
