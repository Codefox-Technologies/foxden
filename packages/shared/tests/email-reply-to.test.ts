import { afterEach, describe, expect, it } from "vitest";
import { defaultReplyTo } from "../src/email/envelope.ts";
import { sendResendEmail } from "../src/email/resend.ts";
import { createMailTransport, type MailMessage } from "../src/email/transport.ts";

const before = process.env.EMAIL_REPLY_TO;
afterEach(() => {
  if (before === undefined) delete process.env.EMAIL_REPLY_TO;
  else process.env.EMAIL_REPLY_TO = before;
});

const mail = (extra: Partial<MailMessage> = {}): MailMessage => ({ to: "dana@northwind.example", subject: "Sign in", html: "<p>Hi</p>", text: "Hi", emailType: "signin", ...extra });

/** An SMTP transport whose wire is a recorder: what it was asked to send. */
function smtp() {
  const sent: Record<string, unknown>[] = [];
  const transport = createMailTransport({
    config: () => ({ EMAIL_BACKEND: "smtp", SMTP_URL: "smtp://relay.example:2465" }),
    fromAddress: () => "hello@foxden.example",
    tagsFor: () => [],
    smtpFactory: () => ({ sendMail: async (options: Record<string, unknown>) => { sent.push(options); return { messageId: "<m1>" }; } }),
  } as never);
  return { send: (m: MailMessage) => transport.sendMail(m), sent };
}

/** sendResendEmail against a recorded fetch: the JSON body it posted. */
async function resendBody(email: Record<string, unknown>, byPerson?: boolean) {
  let body: Record<string, unknown> = {};
  await sendResendEmail({ from: "hello@foxden.example", to: "dana@northwind.example", subject: "Hi", html: "<p>Hi</p>", text: "Hi", ...email } as never, {
    apiKey: "re_test",
    byPerson,
    fetcher: (async (_url: string, init: { body: string }) => { body = JSON.parse(init.body); return new Response(JSON.stringify({ id: "e1" }), { status: 200 }); }) as never,
  });
  return body;
}

describe("a reply to Foxden's automatic mail", () => {
  it("goes to EMAIL_REPLY_TO when the mail names nowhere itself", async () => {
    process.env.EMAIL_REPLY_TO = "owner@larkmoor.example";
    const { send, sent } = smtp();
    await send(mail());
    expect(sent[0]?.replyTo).toBe("owner@larkmoor.example");
    expect((await resendBody({})).reply_to).toBe("owner@larkmoor.example");
  });

  it("keeps a reply-to the mail set itself (Culpeo's inbox, a signing request's sender)", async () => {
    process.env.EMAIL_REPLY_TO = "owner@larkmoor.example";
    const { send, sent } = smtp();
    await send(mail({ replyTo: "inbox@support.larkmoor.example" }));
    expect(sent[0]?.replyTo).toBe("inbox@support.larkmoor.example");
    expect((await resendBody({ reply_to: "sender@larkmoor.example" })).reply_to).toBe("sender@larkmoor.example");
  });

  it("never adds one to a mail a person wrote", async () => {
    process.env.EMAIL_REPLY_TO = "owner@larkmoor.example";
    const { send, sent } = smtp();
    await send(mail({ byPerson: true }));
    expect(sent[0]).not.toHaveProperty("replyTo");
    expect(await resendBody({}, true)).not.toHaveProperty("reply_to");
  });

  it("adds none when the setting is unset or not a plain address", async () => {
    delete process.env.EMAIL_REPLY_TO;
    expect(defaultReplyTo()).toBeUndefined();
    expect(await resendBody({})).not.toHaveProperty("reply_to");
    for (const bad of ["", "Support <support@codefox.example>", "support@codefox.example\r\nBcc: x@evil.example", "nobody"]) {
      expect(defaultReplyTo(false, { EMAIL_REPLY_TO: bad })).toBeUndefined();
    }
    expect(defaultReplyTo(false, { EMAIL_REPLY_TO: " support@codefox.example " })).toBe("support@codefox.example");
  });
});
