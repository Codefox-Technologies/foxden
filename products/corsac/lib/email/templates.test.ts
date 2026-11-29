import { describe, expect, it, vi } from "vitest";

const fakeEnv = vi.hoisted(() => ({
  BASE_URL: "https://sign.acme.example",
  ORG_NAME: "Acme Legal",
}));

vi.mock("@/lib/config/env", () => ({ env: () => fakeEnv }));

import { completionNotice, inviteEmail, userInviteEmail, voidNotice } from "./templates";

const doc = {
  id: "doc_1",
  title: "Master Services Agreement",
  emailSubject: null as string | null,
  emailMessage: null as string | null,
};

const recipient = {
  id: "rcp_1",
  name: "Ada Lovelace",
  email: "ada@x.com",
  signingToken: "sgn_tok123",
};

const SIGN_URL = "https://sign.acme.example/sign/sgn_tok123";

describe("inviteEmail", () => {
  it("builds the invite with the signing link and default subject", () => {
    const m = inviteEmail({ doc, recipient, senderName: "Grace Hopper" });
    expect(m.emailType).toBe("invite");
    expect(m.to).toBe("ada@x.com");
    expect(m.subject).toBe("Signature requested: Master Services Agreement");
    expect(m.html).toContain(SIGN_URL);
    expect(m.text).toContain(SIGN_URL);
    expect(m.html).toContain("Grace Hopper");
    expect(m.text).toContain("Grace Hopper");
    expect(m.documentId).toBe("doc_1");
    expect(m.recipientId).toBe("rcp_1");
  });

  it("escapes user-controlled strings in the HTML body", () => {
    const m = inviteEmail({
      doc: { ...doc, title: "A & B <Co>" },
      recipient,
      senderName: "Grace Hopper",
    });
    expect(m.html).toContain("A &amp; B &lt;Co&gt;");
    expect(m.html).not.toContain("<Co>");
    expect(m.text).toContain("A & B <Co>");
  });
});

describe("completionNotice", () => {
  const sealing = {
    verifyUrl: "https://sign.acme.example/verify/vtok_1",
    sealFingerprint: "ab".repeat(32),
  };
  const attachmentKeys = [
    { filename: "Master Services Agreement (signed).pdf", fileKey: "artifacts/doc_1/r2.pdf" },
    { filename: "Master Services Agreement (certificate).pdf", fileKey: "certificates/doc_1.pdf" },
  ];

  it("recipient audience gets plain all-parties-signed text, no document link", () => {
    const m = completionNotice({ doc, to: "ada@x.com", audience: "recipient", ...sealing, attachmentKeys });
    expect(m.emailType).toBe("completion");
    expect(m.text).toContain("Everyone has signed.");
    expect(m.html).not.toContain("/documents/doc_1");
    expect(m.text).not.toContain("/documents/doc_1");
  });

  it("every body carries the verify URL and the seal-fingerprint footer line", () => {
    const m = completionNotice({ doc, to: "ada@x.com", audience: "recipient", ...sealing, attachmentKeys });
    for (const body of [m.text, m.html]) {
      expect(body).toContain(sealing.verifyUrl);
      expect(body).toContain(`(SHA-256), for your records: ${sealing.sealFingerprint}`);
    }
  });

});

describe("voidNotice", () => {
  it("announces the void with no signing link", () => {
    const m = voidNotice({ doc, to: "ada@x.com" });
    expect(m.emailType).toBe("void_notice");
    expect(m.to).toBe("ada@x.com");
    expect(m.subject).toContain("Master Services Agreement");
    expect(m.html).not.toContain("/sign/");
    expect(m.text).not.toContain("/sign/");
  });
});

describe("userInviteEmail", () => {
  const ACCEPT_URL = "https://sign.acme.example/invite/inv_tok123";

  it("escapes the inviting admin's name in the HTML body", () => {
    const m = userInviteEmail({
      to: "new@x.com",
      url: ACCEPT_URL,
      invitedByName: 'Ada <script>alert("x")</script>',
    });
    expect(m.html).toContain("&lt;script&gt;");
    expect(m.html).not.toContain("<script>");
  });
});
