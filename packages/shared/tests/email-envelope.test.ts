import { describe, expect, it } from "vitest";
import { AUTOMATIC_HEADERS, finishMail, formatSender, htmlToText, subjectLine, unsubscribeHeaders } from "../src/email/envelope.ts";
import { sendResendEmail } from "../src/email/resend.ts";

describe("subjectLine", () => {
  it("a line break typed into a name cannot start a header of its own", () => {
    // The attack: a name field on a public form carrying "\r\nBcc: everyone@victim.example".
    expect(subjectLine("Referral from Ada\r\nBcc: everyone@victim.example")).toBe("Referral from Ada Bcc: everyone@victim.example");
    expect(subjectLine("a b\u0000c\u007f")).toBe("a bc");
  });

  it("trims, collapses spaces and stops at the cap", () => {
    expect(subjectLine("  New   response  ")).toBe("New response");
    expect(subjectLine("x".repeat(500))).toHaveLength(200);
  });
});

describe("formatSender", () => {
  it("a name a person typed cannot close the name or the address early", () => {
    expect(formatSender('Acme "Sales" <evil@x.test>\r\nBcc: a@b.c', "no-reply@acme.example")).toBe(
      '"Acme Sales evil@x.test Bcc: a@b.c" <no-reply@acme.example>',
    );
    expect(formatSender("back\\slash", "a@b.example")).toBe("backslash <a@b.example>");
  });

  it("quotes a name only where the grammar asks, and a blank name is the bare address", () => {
    expect(formatSender("Acme Sales", "a@b.example")).toBe("Acme Sales <a@b.example>");
    expect(formatSender("Acme, Inc.", "a@b.example")).toBe('"Acme, Inc." <a@b.example>');
    expect(formatSender("  ", "a@b.example")).toBe("a@b.example");
    expect(formatSender(null, "a@b.example")).toBe("a@b.example");
  });
});

describe("unsubscribeHeaders", () => {
  it("one address, and the one-click pair only when asked", () => {
    expect(unsubscribeHeaders("https://x.example/settings")).toEqual({ "List-Unsubscribe": "<https://x.example/settings>" });
    expect(unsubscribeHeaders("https://x.example/stop?t=1", { oneClick: true })).toEqual({
      "List-Unsubscribe": "<https://x.example/stop?t=1>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
  });
});

describe("htmlToText", () => {
  it("keeps the words, the links and the list, and drops what is hidden", () => {
    const html = `<!doctype html><html><head><title>T</title><style>p{}</style></head><body>
      <div style="display:none;max-height:0">preview line</div>
      <p>Hello &amp; welcome, Ada&rsquo;s team.</p>
      <ul><li>One</li><li>Two</li></ul>
      <p><a href="https://x.example/a?b=1&amp;c=2">Open it</a> or <a href="mailto:help@x.example">help@x.example</a></p>
      <p><a href="https://x.example/raw">https://x.example/raw</a></p>
    </body></html>`;
    expect(htmlToText(html)).toBe(
      ["Hello & welcome, Ada’s team.", "", "- One", "- Two", "", "Open it (https://x.example/a?b=1&c=2) or help@x.example", "", "https://x.example/raw"].join("\n"),
    );
  });
});

describe("finishMail", () => {
  const mail = { subject: "Hi\nthere", html: "<p>Body</p>" };

  it("gives every mail a one-line subject, a text part and the automatic-mail headers", () => {
    expect(finishMail(mail)).toEqual({ subject: "Hi there", html: "<p>Body</p>", text: "Body", headers: AUTOMATIC_HEADERS });
  });

  it("keeps the caller's text and headers, whatever their letter case", () => {
    const done = finishMail({ ...mail, text: "own", headers: { "auto-submitted": "auto-replied", "List-Unsubscribe": "<https://x.example/u>" } });
    expect(done.text).toBe("own");
    expect(done.headers).toEqual({ "X-Auto-Response-Suppress": "OOF, AutoReply", "auto-submitted": "auto-replied", "List-Unsubscribe": "<https://x.example/u>" });
  });

  it("a person's own mail carries no automatic-mail header, and finishing twice changes nothing", () => {
    expect(finishMail(mail, { byPerson: true }).headers).toEqual({});
    const once = finishMail(mail);
    expect(finishMail(once)).toEqual(once);
  });

  it("is applied by the Resend driver, so no caller can send HTML alone", async () => {
    let sent: Record<string, unknown> = {};
    const fetcher = (async (_url: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ id: "em_1" }), { status: 200 });
    }) as unknown as typeof fetch;
    await sendResendEmail({ from: "a@b.example", to: "c@d.example", subject: "S\r\nBcc: x@y.example", html: "<p>Only HTML</p>" }, { apiKey: "k", fetcher });
    expect(sent.text).toBe("Only HTML");
    expect(sent.subject).toBe("S Bcc: x@y.example");
    expect(sent.headers).toEqual(AUTOMATIC_HEADERS);
    await sendResendEmail({ from: "a@b.example", to: "c@d.example", subject: "S", html: "<p>x</p>" }, { apiKey: "k", fetcher, byPerson: true });
    expect(sent.headers).toEqual({});
    expect(sent).not.toHaveProperty("byPerson");
  });
});
