import { describe, expect, it, vi } from "vitest";
import { lintReport } from "@codefox/shared/email/lint.ts";

const fakeEnv = vi.hoisted(() => ({ BASE_URL: "https://sign.acme.example", ORG_NAME: "Acme Legal" }));
vi.mock("@/lib/config/env", () => ({ env: () => fakeEnv }));

import * as templates from "./templates";

/**
 * Every mail Corsac sends, read the way a spam filter and a careful reader would
 * (`lintEmail`, @codefox/shared/email/lint): a text part, a plain subject, no
 * link that shows one address and opens another, nothing hidden, no em dash.
 * A new builder is added to this list with the template that introduces it.
 */
const doc = { id: "doc_1", title: "Master Services Agreement", emailSubject: null, emailMessage: "Please sign by Friday." };
const recipient = { id: "rcp_1", name: "Ada Lovelace", email: "ada@x.example", signingToken: "sgn_tok123" };
const branding = { name: "Acme Legal", logoUrl: "/api/brand/logo?v=1", accentFill: "#1f4e3d", supportEmail: "help@acme.example", footer: "Acme Legal Ltd, registered in England 01234567" };
const hash = "ab".repeat(32);

const mails = {
  invite: templates.inviteEmail({ doc, recipient, senderName: "Grace Hopper", branding }),
  inviteSelf: templates.inviteEmail({ doc, recipient: { ...recipient, role: "approver" }, senderName: "Grace Hopper", selfSigner: true }),
  yourTurn: templates.yourTurnEmail({ doc, recipient: { ...recipient, role: "viewer" } }),
  reminder: templates.reminderEmail({ doc, recipient, branding }),
  delegatedInvite: templates.delegatedInviteEmail({ doc, recipient, fromName: "Bob", reason: "On leave", needsAccessCode: true }),
  delegationNotice: templates.delegationNotice({ doc, to: "owner@x.example", from: { name: "Bob", email: "bob@x.example" }, delegate: { name: "Cy", email: "cy@x.example" }, reason: "On leave", headHash: hash, accessCodeCleared: true }),
  ownerSigned: templates.ownerSignedNotice({ doc, owner: { email: "owner@x.example" }, recipient }),
  eventNotice: templates.documentEventNotice({ doc, to: "owner@x.example", event: "document.expired" }),
  directLinkOpened: templates.directLinkOpenedNotice({ doc, to: "owner@x.example", signerName: "Ada Lovelace" }),
  completion: templates.completionNotice({ doc, to: "ada@x.example", audience: "owner", verifyUrl: "https://sign.acme.example/verify/v1", sealFingerprint: hash, branding }),
  completionLinkOnly: templates.completionNotice({ doc, to: "ada@x.example", audience: "recipient", verifyUrl: "https://sign.acme.example/verify/v1", sealFingerprint: hash, linkOnly: true }),
  decline: templates.declineNotice({ doc, to: "owner@x.example", recipientName: "Ada Lovelace", reason: "Wrong entity", headHash: hash }),
  void: templates.voidNotice({ doc, to: "ada@x.example", headHash: hash }),
  expiry: templates.expiryNotice({ doc, to: "ada@x.example" }),
  userInvite: templates.userInviteEmail({ to: "new@x.example", url: "https://sign.acme.example/invite/tok", invitedByName: "Grace Hopper" }),
  code: templates.codeEmail({ to: "ada@x.example", code: "482913", minutes: 10 }),
  passwordReset: templates.passwordResetEmail({ to: "ada@x.example", url: "https://sign.acme.example/reset/tok" }),
};

describe("every Corsac mail passes the deliverability lint", () => {
  for (const [name, mail] of Object.entries(mails)) {
    it(name, () => {
      expect(lintReport(mail)).toEqual([]);
    });
  }
});
