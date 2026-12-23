import { eq } from "drizzle-orm";
import { quoteWords } from "../quote-words";
import { MEMBERSHIP_COPY } from "@codefox/shared/access";
import { features } from "@/config/env";
import { db } from "@/db/client";
import { users } from "@/db/schema";
import { peopleChangeRefusal } from "@/modules/access/people-from-admin";
import { AgentAdminError, MembershipError, setMemberRole, setMemberSeesTeam } from "@/modules/auth/members";
import { inviteTeammate, passwordIsTheDoor } from "@/modules/auth/onboarding";
import { setCloudtalkAgentId } from "@/modules/auth/service";
import { signInDoor, signInDoors } from "@/modules/auth/sign-in-doors";
import { capeRecording } from "@/modules/calls/cape-recording";
import { updateWinbackFromInput } from "@/modules/deals/service";
import { corsacFileForActivity } from "@/modules/documents/corsac-file";
import { exportCsv } from "@/modules/exports/csv";
import { partnerAgreementFile, proposalFile, uploadPartnerAgreement, uploadProposal } from "@/modules/files/stored-uploads";
import { panelEvents, panelImport, panelMessages, panelSignals, type PanelAnswer } from "@/modules/integrations/panel-core";
import { googlePanel, mailboxConnectUrl, mailboxStatus, microsoftPanel } from "@/modules/integrations/panels";
import { newLeadAlertsFor, pushSubscriptionCounts } from "@/modules/notifications/service";
import { createPartnerLeadFromLead } from "@/modules/partner-leads/service";
import { PartnerExistsError } from "@/modules/partners/service";
import { invitePartnerAndMail } from "@/modules/portal/invite";
import { getSettings } from "@/modules/settings/registry";
import { ToolInputError } from "../errors";
import type { AccountLayer } from "../tools/account";
import { decodeFileBase64 } from "../tools/client-record";
import type { FilesLayer, ToolFile } from "../tools/files";
import type { MailboxLayer } from "../tools/mailbox";
import type { RecordExtrasLayer } from "../tools/record-extras";
import type { TeamLayer } from "../tools/team";
import { type WriteCaller } from "./kit";

function partnersOn(): void {
  if (!features.module("partners")) throw new ToolInputError("The partners module is switched off on this instance.");
}

const panelOf = (provider: "google" | "microsoft") => (provider === "google" ? googlePanel : microsoftPanel);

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
  /** The caller's email is who Cape and Corsac log a read under, as the routes pass it. */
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
      })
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
  };

  const files: FilesLayer = {
    exportRecords: async ({ object, filters }) => {
      if (object === "partners" || object === "partner_leads") partnersOn();
      const { csv, fileName } = await exportCsv(object, new URLSearchParams(filters ?? {}), actorUserId);
      return { bytes: new TextEncoder().encode(csv), fileName, contentType: "text/csv; charset=utf-8" };
    },
    downloadQuotePdf: async ({ quoteId }) => {
      // Loaded on call: the quote's print module draws with the page's date helpers.
      const [{ renderQuotePdf }, t] = await Promise.all([import("@/modules/proposals/quote-pdf"), quoteWords()]);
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

  return { people: teamLayer, account, files, mailbox, recordExtras };
}
