import { eq } from "drizzle-orm";
import { MEMBERSHIP_COPY } from "@codefox/shared/access";
import { relayBugReport } from "@codefox/shared/contracts/bug-report";
import { isDriverError } from "@codefox/shared/http/action";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { sidecarCheck } from "@codefox/shared/updates/registry-check.ts";
import { answerApply, readUpdatesStatus, releaseNotesUrl } from "@codefox/shared/updates/status.ts";
import { requestUpdate, updaterConfigured, updaterStatus } from "@codefox/shared/updates/updater-client.ts";
import { readPreferencesChange } from "@codefox/shared/notifications/email";
import { domainOf, orgIdForDomain } from "@codefox/shared/tenancy";
import { allowedEmailDomains, bugReportDestination, features } from "@/config/env";
import { db } from "@/db/client";
import { users } from "@/db/schema";
import { FENNEC_UPDATER } from "@/lib/updater";
import { rateLimit } from "@/lib/rate-limit";
import { peopleChangeRefusal } from "@/modules/access/people-from-admin";
import {
  acceptProspect,
  assertProspectAccess,
  assignProspect,
  convertProspect,
  dismissProspect,
} from "@/modules/acquisition/lifecycle";
import { currentCampaignRevision, getCampaign, getProspectDetail, listProspects } from "@/modules/acquisition/repository";
import { assertSourcesEnabled, createV2Campaign, latestSignalPacks, updateV2Campaign } from "@/modules/acquisition/service";
import type { AcquisitionV2CampaignInput } from "@/modules/acquisition/validation";
import { AgentAdminError, MembershipError, setMemberRole, setMemberSeesTeam } from "@/modules/auth/members";
import { inviteTeammate, passwordIsTheDoor } from "@/modules/auth/onboarding";
import { setCloudtalkAgentId } from "@/modules/auth/service";
import { signInDoor, signInDoors } from "@/modules/auth/sign-in-doors";
import { capeRecording } from "@/modules/calls/cape-recording";
import { CopilotError, TURNS_PER_MINUTE, copilotOn, listThreads, readThread } from "@/modules/copilot/service";
import { updateWinbackFromInput } from "@/modules/deals/service";
import { corsacFileForActivity } from "@/modules/documents/corsac-file";
import { exportCsv } from "@/modules/exports/csv";
import { partnerAgreementFile, proposalFile, uploadPartnerAgreement, uploadProposal } from "@/modules/files/stored-uploads";
import { retractSyncedEmails } from "@/modules/integrations/google/residue";
import { panelEvents, panelImport, panelMessages, panelSignals, type PanelAnswer } from "@/modules/integrations/panel-core";
import { googlePanel, mailboxConnectUrl, mailboxStatus, microsoftPanel } from "@/modules/integrations/panels";
import { clearFeed } from "@/modules/notifications/feed";
import { applyPreferences, preferencesOf } from "@/modules/notifications/preferences";
import { newLeadAlertsFor, pushSubscriptionCounts } from "@/modules/notifications/service";
import { createPartnerLeadFromLead } from "@/modules/partner-leads/service";
import { PartnerExistsError } from "@/modules/partners/service";
import { invitePartnerAndMail } from "@/modules/portal/invite";
import { optionList } from "@/modules/settings/option-lists";
import { getSettings } from "@/modules/settings/registry";
import { listWebhookDeliveries } from "@/modules/webhooks/deliveries";
import { ToolInputError } from "../errors";
import type { AccountLayer } from "../tools/account";
import type { AcquisitionLayer } from "../tools/acquisition";
import type { CopilotLayer } from "../tools/copilot";
import { decodeFileBase64 } from "../tools/client-record";
import type { FilesLayer, ToolFile } from "../tools/files";
import type { MailboxLayer } from "../tools/mailbox";
import type { RecordExtrasLayer } from "../tools/record-extras";
import type { TeamLayer } from "../tools/team";
import { acquisitionOn, type WriteCaller } from "./kit";

/**
 * The screens that had no tool until the parity map: each binding calls what its page, route or
 * server action calls, behind the same guard. Where the logic lived inside a route or an action it was moved into a
 * module function that both call (`modules/exports/csv.ts`, `modules/integrations/panel-core.ts`,
 * `modules/files/stored-uploads.ts`, `modules/copilot/turn.ts` and the rest); nothing here decides anything a screen
 * does not.
 */

/**
 * A refusal the screen shows a person in its own words (`actionError`'s rule): an `Error` with a message reaches
 * the agent as that sentence, while a database error stays scrubbed.
 */
async function inScreenWords<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (!isDriverError(err) && err instanceof Error && err.message && !(err instanceof ToolInputError)) {
      throw new ToolInputError(err.message);
    }
    throw err;
  }
}

function partnersOn(): void {
  if (!features.module("partners")) throw new ToolInputError("The partners module is switched off on this instance.");
}

function copilotModuleOn(): void {
  if (!features.module("copilot")) throw new ToolInputError("The copilot module is switched off on this instance.");
}

const panelOf = (provider: "google" | "microsoft") => (provider === "google" ? googlePanel : microsoftPanel);

/** A panel answer as a tool answers: the body, or its error in words. */
function panelResult(answer: PanelAnswer): Record<string, unknown> {
  if (answer.status === 200) return answer.body;
  const error = String(answer.body.error ?? "failed");
  if (error === "not_connected") return { ok: false, error: "not_connected", next: "Connect your mailbox first: connect_mailbox." };
  throw new ToolInputError(
    answer.status === 503 ? "That mailbox provider is not configured on this instance." : error,
  );
}

const subjectOf = (input: { dealId?: string; leadId?: string; contactId?: string }) => ({
  dealId: input.dealId,
  leadId: input.leadId,
  contactId: input.contactId,
});

export function surfaceBindings({ actorUserId, adminOnly, callerRole, team }: WriteCaller) {
  /** The caller's own row: their email is who Cape and Corsac log a read under, as the routes pass it. */
  const me = async () => {
    const [row] = await db.select().from(users).where(eq(users.id, actorUserId)).limit(1);
    if (!row) throw new ToolInputError("Your account was not found.");
    return row;
  };
  const viewer = async () => ({ id: actorUserId, role: callerRole, seesTeam: await team() });
  const file = (result: { ok: true; bytes: Uint8Array; contentType: string; fileName: string }): ToolFile => ({
    bytes: result.bytes,
    contentType: result.contentType,
    fileName: result.fileName,
  });

  const acquisition: AcquisitionLayer = {
    listCampaignProspects: async (input) => {
      acquisitionOn();
      // A member reads their own, as the inbox shows them; a manager or someone who sees the team, anyone's.
      const ownerId = (await team()) ? input.ownerId : actorUserId;
      return listProspects(db, { ...input, ownerId, limit: input.limit ?? 25, offset: input.offset ?? 0 });
    },
    getCampaignProspect: async ({ prospectId }) => {
      acquisitionOn();
      const detail = await getProspectDetail(db, prospectId);
      if (!detail || (!(await team()) && detail.match.ownerId !== actorUserId)) throw new ToolInputError("No such prospect.");
      return { ...detail, dismissalReasons: await optionList(db, "acquisition_disposition") };
    },
    acceptCampaignProspect: async (input) => {
      acquisitionOn();
      const user = await viewer();
      return inScreenWords(() =>
        db.transaction(async (tx) => {
          await assertProspectAccess(tx, input.prospectId, user);
          return acceptProspect(tx, {
            campaignProspectId: input.prospectId,
            actorUserId,
            selectedCompanyId: input.selectedCompanyId ?? null,
            // A manager, or someone who sees the team, gives it to anyone; anyone else keeps it.
            ownerId: user.seesTeam ? (input.ownerId ?? null) : actorUserId,
            rejectionOverrideReason: input.rejectionOverrideReason,
          });
        }),
      );
    },
    dismissCampaignProspect: async (input) => {
      acquisitionOn();
      const user = await viewer();
      await inScreenWords(() =>
        db.transaction(async (tx) => {
          await assertProspectAccess(tx, input.prospectId, user);
          await dismissProspect(tx, input.prospectId, actorUserId, input.category, input.reason?.trim() ?? "");
        }),
      );
      return { ok: true as const };
    },
    assignCampaignProspect: (input) =>
      adminOnly(async () => {
        acquisitionOn();
        await inScreenWords(() => db.transaction((tx) => assignProspect(tx, input.prospectId, input.ownerId || null, actorUserId)));
        return { ok: true as const };
      }),
    convertCampaignProspect: async (input) => {
      acquisitionOn();
      const user = await viewer();
      return inScreenWords(() =>
        db.transaction(async (tx) => {
          await assertProspectAccess(tx, input.prospectId, user);
          return convertProspect(tx, { campaignProspectId: input.prospectId, contactId: input.contactId, actorUserId });
        }),
      );
    },
    getCampaign: async ({ campaignId }) => {
      acquisitionOn();
      const enabledSources = features.enabledAcquisitionSources();
      if (!campaignId) return { campaign: null, revision: null, starterSignalPacks: await latestSignalPacks(db), enabledSources };
      const campaign = await getCampaign(db, campaignId);
      if (!campaign) throw new ToolInputError("No such campaign; list_campaigns lists them.");
      return { campaign, revision: await currentCampaignRevision(db, campaignId), enabledSources };
    },
    saveCampaign: (input) =>
      adminOnly(async () => {
        acquisitionOn();
        const campaign = input.campaign as unknown as AcquisitionV2CampaignInput;
        const sources = Array.isArray(campaign.sources) ? campaign.sources : [];
        return inScreenWords(async () => {
          assertSourcesEnabled(sources.map((s) => String((s as { sourceType?: unknown }).sourceType ?? "")));
          return db.transaction(async (tx) => {
            if (input.campaignId) {
              await updateV2Campaign(tx, input.campaignId, campaign, actorUserId);
              return { campaignId: input.campaignId, created: false };
            }
            return { campaignId: await createV2Campaign(tx, campaign, actorUserId), created: true };
          });
        });
      }),
  };

  const teamLayer: TeamLayer = {
    inviteMember: (input) =>
      adminOnly(async () => {
        const managed = peopleChangeRefusal();
        if (managed) throw new ToolInputError(managed);
        // The invitation is then its own one-time link, a credential no tool hands over.
        if (passwordIsTheDoor()) {
          throw new ToolInputError(
            "On this server an invitation is a one-time link the colleague sets their password with, and a tool never hands over a credential: invite them from Settings, People, which shows the link to pass on.",
          );
        }
        const invited = await inviteTeammate(db, actorUserId, input);
        if (!invited.ok) throw new ToolInputError(invited.error);
        return { ok: true as const, signIn: invited.link, next: "Tell them to sign in there with the address they were invited at." };
      }),
    setUserRole: (input) =>
      adminOnly(async () => {
        const managed = peopleChangeRefusal();
        if (managed) throw new ToolInputError(managed);
        try {
          await setMemberRole(db, actorUserId, input.userId, input.role);
        } catch (e) {
          if (e instanceof AgentAdminError) return { ok: false as const, error: e.message };
          if (e instanceof MembershipError) return { ok: false as const, error: e.reason === "last-admin" ? MEMBERSHIP_COPY.lastAdmin : "Member not found" };
          throw e;
        }
        return { ok: true as const };
      }),
    setUserSeesTeam: (input) =>
      adminOnly(async () => {
        const managed = peopleChangeRefusal();
        if (managed) throw new ToolInputError(managed);
        try {
          await setMemberSeesTeam(db, actorUserId, input.userId, input.seesTeam === true);
        } catch (e) {
          if (e instanceof MembershipError) return { ok: false as const, error: e.reason === "last-admin" ? MEMBERSHIP_COPY.lastAdmin : "Member not found" };
          throw e;
        }
        return { ok: true as const };
      }),
    getUpdateStatus: () =>
      adminOnly(() =>
        readUpdatesStatus({
          stamp: readBuildStamp(process.env),
          check: () => sidecarCheck(FENNEC_UPDATER),
          configured: updaterConfigured(FENNEC_UPDATER),
          journal: () => updaterStatus(FENNEC_UPDATER),
          notesUrl: releaseNotesUrl(process.env),
        }),
      ),
    applyUpdate: (input) =>
      adminOnly(async () => {
        const answer = await answerApply({
          body: input.tag ? { tag: input.tag } : {},
          configured: updaterConfigured(FENNEC_UPDATER),
          check: () => sidecarCheck(FENNEC_UPDATER),
          request: (tag) => requestUpdate(FENNEC_UPDATER, tag),
        });
        return answer.status >= 400 ? { ok: false, status: answer.status, ...answer.body } : answer.body;
      }),
    listWebhookDeliveries: (input) =>
      adminOnly(async () => {
        const listed = await listWebhookDeliveries(db, {
          status: input.status,
          source: input.source,
          limit: input.limit ?? 50,
          offset: input.offset ?? 0,
        });
        // The stored body is left out: Corsac's carry verify links that open a signed PDF with no sign-in.
        return { ...listed, rows: listed.rows.map(({ payload: _payload, ...row }) => row) };
      }),
    retractSyncedEmails: (input) =>
      adminOnly(async () => ({ retracted: (await db.transaction((tx) => retractSyncedEmails(tx, input.ledgerIds, actorUserId))).length })),
  };

  const account: AccountLayer = {
    getMyAccount: async () => {
      const [row, alerts, devices] = await Promise.all([me(), newLeadAlertsFor(db, actorUserId), pushSubscriptionCounts(db)]);
      return {
        id: row.id,
        name: row.name,
        email: row.email,
        role: row.role,
        seesTeam: row.role === "admin" || row.seesTeam,
        signIn: signInDoor(signInDoors()),
        hasPassword: row.passwordHash != null,
        cloudtalkAgentId: row.cloudtalkAgentId,
        newLeadAlerts: alerts.newLeads,
        teamNewLeadAlerts: alerts.team,
        notificationDevices: devices.get(actorUserId) ?? 0,
      };
    },
    setMyCloudtalkAgent: async ({ agentId }) => db.transaction((tx) => setCloudtalkAgentId(tx, actorUserId, agentId)),
    getNotificationPreferences: async () => preferencesOf(db, actorUserId, await getSettings(db)),
    setNotificationPreferences: async (input) => {
      const nouns = await getSettings(db);
      const change = readPreferencesChange(input, await preferencesOf(db, actorUserId, nouns));
      if (!change) {
        throw new ToolInputError(
          "Nothing to change, or a topic or choice this list does not offer: choices maps a topic id to one of its email choices, inbox maps a topic id to true or false (get_notification_preferences).",
        );
      }
      return db.transaction(async (tx) => {
        await applyPreferences(tx, actorUserId, change);
        return preferencesOf(tx, actorUserId, nouns);
      });
    },
    clearMyNotifications: async ({ ids }) => ({ cleared: await clearFeed(db, actorUserId, ids?.slice(0, 500)) }),
    reportBug: async (input) => {
      const destination = bugReportDestination();
      if (!destination) throw new ToolInputError("Bug reports are not set up on this server, so nothing was sent.");
      const row = await me();
      // Stamped here, never read from the arguments, as the route stamps them from its session.
      const result = await relayBugReport({
        body: {
          kind: input.kind,
          severity: input.severity,
          description: input.description,
          context: { pageUrl: input.pageUrl ?? null, route: input.route ?? null, capturedAt: new Date().toISOString() },
        },
        destination,
        source: "fennec",
        orgId: orgIdForDomain(allowedEmailDomains()[0] ?? domainOf(row.email)),
        reporter: { email: row.email, name: row.name },
      });
      if (result.status !== 200) {
        throw new ToolInputError(
          result.status === 502
            ? "The report could not be delivered to the Codefox intake. Nothing was filed; try again."
            : "The report was refused by the intake.",
        );
      }
      return result.body;
    },
  };

  const files: FilesLayer = {
    exportRecords: async ({ object, filters }) => {
      if (object === "partners" || object === "partner_leads") partnersOn();
      const { csv, fileName } = await exportCsv(object, new URLSearchParams(filters ?? {}), actorUserId);
      return { bytes: new TextEncoder().encode(csv), fileName, contentType: "text/csv; charset=utf-8" };
    },
    downloadQuotePdf: async ({ quoteId }) => {
      // Loaded on call: the quote's print module draws with the page's date helpers.
      const [{ renderQuotePdf }, { createTranslator }, messages, { renameMessages }] = await Promise.all([
        import("@/modules/proposals/quote-pdf"),
        import("next-intl"),
        import("../../../messages/en.json"),
        import("@/modules/leads/noun"),
      ]);
      const t = createTranslator({ locale: "en", messages: renameMessages(messages.default, await getSettings(db)), namespace: "quoteDocument" }) as unknown as (
        key: string,
        values?: Record<string, string | number>,
      ) => string;
      const result = await renderQuotePdf(db, quoteId, t);
      if (!result.ok) throw new ToolInputError(t(`pdf.${result.key}`));
      return { bytes: result.pdf, fileName: result.fileName, contentType: "application/pdf" };
    },
    getCallRecording: async ({ callId }) => {
      const result = await capeRecording(db, { callId }, (await me()).email ?? null);
      if (!result.ok) {
        throw new ToolInputError(
          result.reason === "off"
            ? "Cape is not linked to this instance, so there are no recordings."
            : result.reason === "not_found"
              ? "That call has no recording (it is not a Cape call, or its recording was deleted in Cape)."
              : "Cape would not hand the recording over just now; try again later.",
        );
      }
      return file(result);
    },
    downloadSignedDocument: async ({ activityId }) => {
      const result = await corsacFileForActivity(db, activityId, (await me()).email ?? null);
      if (!result.ok) {
        if (result.reason === "not_found") throw new ToolInputError("That timeline entry has no signed document.");
        throw new ToolInputError(
          result.inCorsac ? `Corsac would not hand the file over; it opens in Corsac at ${result.inCorsac}.` : "Corsac would not hand the file over just now.",
        );
      }
      return file(result);
    },
    downloadProposalFile: async ({ proposalId }) => {
      const found = await proposalFile(db, proposalId);
      if ("missing" in found) throw new ToolInputError(found.missing === "not found" ? "That proposal has no file." : "That proposal's file is missing from storage.");
      return { bytes: new Uint8Array(found.bytes), fileName: found.fileName, contentType: found.contentType };
    },
    uploadProposal: async (input) => {
      const bytes = decodeFileBase64(input.fileBase64);
      const result = await uploadProposal(
        db,
        {
          dealId: input.dealId,
          name: input.name,
          proposalDate: input.proposalDate,
          status: input.status,
          value: input.value,
          notes: input.notes,
          file: bytes ? { name: input.fileName ?? "file", bytes, type: input.contentType } : undefined,
        },
        actorUserId,
      );
      if (!result.ok) throw new ToolInputError(result.error);
      return { proposalId: result.proposalId };
    },
    downloadPartnerAgreement: async ({ partnerId }) => {
      partnersOn();
      const found = await partnerAgreementFile(db, partnerId);
      if ("missing" in found) throw new ToolInputError(found.missing === "not found" ? "That partner has no agreement file." : "That partner's agreement file is missing from storage.");
      return { bytes: new Uint8Array(found.bytes), fileName: found.fileName, contentType: found.contentType };
    },
    uploadPartnerAgreement: async (input) => {
      partnersOn();
      const bytes = decodeFileBase64(input.fileBase64) ?? Buffer.alloc(0);
      const result = await uploadPartnerAgreement(db, input.partnerId, { name: input.fileName, bytes, type: input.contentType }, actorUserId);
      if (!result.ok) throw new ToolInputError(result.error);
      return { ok: true as const };
    },
  };

  const mailbox: MailboxLayer = {
    getMailboxConnection: async () => ({
      google: await mailboxStatus("google", actorUserId),
      microsoft: await mailboxStatus("microsoft", actorUserId),
    }),
    connectMailbox: async ({ provider }) => {
      const connect = mailboxConnectUrl(provider, actorUserId);
      if (!connect.ok) throw new ToolInputError(connect.error);
      return { provider, consentUrl: connect.url, next: "Open it in a browser signed in as yourself, then check get_mailbox_connection." };
    },
    listMailboxMessages: async (input) =>
      panelResult(await panelMessages(panelOf(input.provider), actorUserId, subjectOf(input), { query: input.query ?? null, skip: input.skip ?? 0 })),
    listMailboxEvents: async (input) => panelResult(await panelEvents(panelOf(input.provider), actorUserId, subjectOf(input))),
    getMailboxSignals: async (input) => panelResult(await panelSignals(panelOf(input.provider), actorUserId, subjectOf(input))),
    logMailboxMessage: async (input) =>
      panelResult(await panelImport(panelOf(input.provider), actorUserId, { ...subjectOf(input), messageId: input.messageId })),
  };

  const copilot: CopilotLayer = {
    listCopilotThreads: async () => {
      copilotModuleOn();
      if (!(await copilotOn(db))) throw new ToolInputError("The copilot is off on this instance.");
      return { threads: await listThreads(db, actorUserId) };
    },
    getCopilotThread: async ({ threadId }) => {
      copilotModuleOn();
      if (!(await copilotOn(db))) throw new ToolInputError("The copilot is off on this instance.");
      const thread = await readThread(db, actorUserId, threadId);
      if (!thread) throw new ToolInputError("That chat is not here.");
      return thread;
    },
    askCopilot: async ({ message, threadId }) => {
      copilotModuleOn();
      if (!(await copilotOn(db))) throw new ToolInputError("The copilot is off on this instance.");
      if (!rateLimit(`copilot-turn:${actorUserId}`, TURNS_PER_MINUTE, 60_000)) {
        throw new ToolInputError("That is a lot of questions in one minute. Give the copilot a moment, then try again.");
      }
      // Loaded on call: a turn reaches this server's own tools in-process, which import this file.
      const { runCopilotTurn } = await import("@/modules/copilot/turn");
      const row = await me();
      const lines: Array<Record<string, unknown>> = [];
      await runCopilotTurn({ user: { id: actorUserId, name: row.name, role: callerRole }, threadId, message, screen: null, visited: [] }, (line) => {
        lines.push(line as unknown as Record<string, unknown>);
      });
      const thread = lines.find((l) => l.type === "thread");
      const last = lines.findLast((l) => l.type === "answer" || l.type === "proposal" || l.type === "error");
      return {
        threadId: thread?.threadId ?? threadId ?? null,
        steps: lines.filter((l) => l.type !== "thread" && l !== last),
        ...(last ?? { type: "error", text: "The copilot gave no answer." }),
        ...(last?.type === "error" ? { ok: false } : {}),
      };
    },
    decideCopilotProposal: async (input) => {
      copilotModuleOn();
      if (!(await copilotOn(db))) throw new ToolInputError("The copilot is off on this instance.");
      const { decideCopilotProposal } = await import("@/modules/copilot/turn");
      try {
        const proposal = await decideCopilotProposal({ userId: actorUserId, role: callerRole, ...input });
        return { status: proposal.status, text: proposal.result?.text ?? "", links: proposal.result?.links ?? [] };
      } catch (err) {
        if (err instanceof CopilotError) {
          return { ok: false, error: err.message, ...(err.proposal ? { status: err.proposal.status, text: err.proposal.result?.text ?? "" } : {}) };
        }
        throw err;
      }
    },
  };

  const recordExtras: RecordExtrasLayer = {
    updateDealWinback: async ({ dealId, ...raw }) =>
      db.transaction((tx) =>
        updateWinbackFromInput(
          tx,
          dealId,
          {
            lostReason: raw.lostReason,
            detailedExplanation: raw.detailedExplanation,
            objections: raw.objections,
            competitor: raw.competitor,
            previousProposal: raw.previousProposal,
            whatWouldChange: raw.whatWouldChange,
            suggestedWinbackDate: raw.suggestedWinbackDate,
          },
          actorUserId,
        ),
      ),
    addLeadAsPartnerLead: async (input) => {
      partnersOn();
      try {
        const created = await db.transaction((tx) => createPartnerLeadFromLead(tx, { ...input, actorUserId }));
        if (!created) throw new ToolInputError("No such lead; list_leads lists them.");
        return created;
      } catch (err) {
        if (err instanceof PartnerExistsError) throw new ToolInputError(err.message);
        throw err;
      }
    },
    invitePartnerToPortal: async (input) => {
      partnersOn();
      // With no mail the link is the only way in, and a link is a credential no tool hands over.
      if (!features.email()) {
        throw new ToolInputError(
          "This server sends no mail, so the invitation could only be its link, a credential a tool never hands over: invite them from the partner page, which shows the link to pass on.",
        );
      }
      const invited = await invitePartnerAndMail(db, input, { userId: actorUserId, role: callerRole });
      if (!invited.ok) return { ok: false as const, error: invited.error };
      return { ok: true as const, email: invited.email, emailed: invited.emailed };
    },
  };

  return { acquisition, people: teamLayer, account, files, mailbox, copilot, recordExtras };
}
