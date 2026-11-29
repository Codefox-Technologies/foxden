import { describe, expect, it } from "vitest";
import { unsubscribeHeaders } from "@codefox/shared/email/envelope";
import { lintReport } from "@codefox/shared/email/lint";
import { renderReplyEmail } from "@/lib/email/reply-template";
import { renderStaffNotificationEmail } from "@/lib/email/staff-notifications";
import { renderPasswordResetEmail } from "@/lib/auth/reset";

// Every mail Culpeo sends, read the way a spam filter and a careful reader would (`lintEmail`,
// @codefox/shared/email/lint). A new mail is added here with the change that introduces it.
describe("every Culpeo mail passes the deliverability lint", () => {
  it("a reply to a visitor, which says how to stop them in a header as well as the footer", () => {
    const email = renderReplyEmail({
      title: "Ask Acme University", tagline: "Admissions", logoUrl: "https://chat.example.test/chat/general/mark?v=3", accent: "#E01A21", ink: "#FFFFFF",
      contactName: "Marco Mendes", visitorMessage: "When does registration close?",
      replies: [{ authorName: "Tokkie", body: "Friday at 5pm, at the registry.", attachments: 1, agentAuthored: true }, { authorName: "Anna", body: "Bring your ID.", attachments: 0, agentAuthored: false }],
      moreCount: 1, resumeUrl: "https://chat.example.test/chat/general/resume?t=abc", unsubscribeUrl: "https://chat.example.test/chat/general/email-updates?t=def",
    });
    const headers = unsubscribeHeaders("https://chat.example.test/chat/general/email-updates/stop?t=def", { oneClick: true });
    expect(lintReport({ ...email, headers, optOut: true })).toEqual([]);
    expect(email.html).toContain("Sent with Culpeo Agent, by <b");
    expect(email.text).toContain("Sent with Culpeo Agent, by Codefox");
  });

  it("a notice to a teammate", () => {
    const email = renderStaffNotificationEmail({ orgName: "Acme Support", kind: "conversation_assigned", actorName: "Lena Ortiz", subject: "Where is my order?", inboxName: "Support", conversationUrl: "https://chat.example.test/inbox?conversation=c1" });
    expect(lintReport(email)).toEqual([]);
  });

  it("a password reset link", () => {
    const { to: _to, ...email } = renderPasswordResetEmail({ to: "anna@example.test", url: "https://chat.example.test/reset-password?token=abc", orgName: "Acme Support" });
    expect(lintReport(email)).toEqual([]);
    expect(email.text).toContain("https://chat.example.test/reset-password?token=abc");
  });
});
