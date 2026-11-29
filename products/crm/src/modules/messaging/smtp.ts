import { randomUUID } from "node:crypto";
import net from "node:net";
import tls from "node:tls";

/**
 * A mail sent over SMTP (configuration plan, Later, INT-04): the mail port's
 * second transport beside Resend, for an instance on its own mail server.
 *
 * Written on node's own sockets rather than a mail library: Fennec sends one
 * message to a few addresses with an HTML part, a text part and a couple of
 * headers, which is a short conversation (EHLO, STARTTLS, AUTH PLAIN, MAIL,
 * RCPT, DATA). ponytail: no attachments, no pooling, one connection a mail;
 * reach for nodemailer if a mail ever needs a file or the volume needs a pool.
 *
 * `SMTP_URL` is `smtp://user:password@host:587` (STARTTLS when the server
 * offers it) or `smtps://…:465` (TLS from the first byte), the suite's
 * spelling. A password never crosses an unencrypted connection, except to a
 * relay on this machine.
 */
export interface SmtpMail {
  from: string;
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
  headers?: Record<string, string>;
  /** A letter from the team that wants a reply: it leaves without the automatic-mail headers (`finishMail`). */
  byPerson?: boolean;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** The bare address of "Name <a@b>" or "a@b". */
const addressOf = (value: string) => (/<([^<>]+)>\s*$/.exec(value)?.[1] ?? value).trim();

/** A header value on one line, as an encoded word when it is not plain ASCII. */
function headerText(value: string): string {
  const line = value.replace(/[\r\n]+/g, " ");
  return /^[\x20-\x7e]*$/.test(line) ? line : `=?UTF-8?B?${Buffer.from(line, "utf8").toString("base64")}?=`;
}

/** "Name <a@b>" with its name encoded where it needs to be. */
function mailbox(value: string): string {
  const address = addressOf(value);
  const name = value.slice(0, value.lastIndexOf("<")).trim().replace(/^"|"$/g, "");
  return value.includes("<") && name ? `${headerText(name)} <${address}>` : address;
}

const base64Lines = (body: string) => Buffer.from(body, "utf8").toString("base64").replace(/.{1,76}/g, "$&\r\n");

/** The message as it crosses DATA: headers, then one HTML part or text and HTML as alternatives. */
export function mimeMessage(mail: SmtpMail, now = new Date()): string {
  const to = Array.isArray(mail.to) ? mail.to : [mail.to];
  const domain = addressOf(mail.from).split("@")[1] ?? "localhost";
  const head = [
    `From: ${mailbox(mail.from)}`,
    `To: ${to.map(mailbox).join(", ")}`,
    `Subject: ${headerText(mail.subject)}`,
    `Date: ${now.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${randomUUID()}@${domain}>`,
    "MIME-Version: 1.0",
    ...Object.entries(mail.headers ?? {}).map(([k, v]) => `${k.replace(/[^\x21-\x39\x3b-\x7e]/g, "")}: ${headerText(v)}`),
  ];
  const part = (type: string, body: string) => `Content-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${base64Lines(body)}`;
  if (!mail.text) return `${head.join("\r\n")}\r\n${part("text/html", mail.html)}`;
  const boundary = `fennec-${randomUUID()}`;
  return [
    ...head,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    part("text/plain", mail.text),
    `--${boundary}`,
    part("text/html", mail.html),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

/** One SMTP conversation over a socket: send a line, read the whole reply. */
class Conversation {
  private buffer = "";
  private waiting: ((reply: { code: number; text: string }) => void) | null = null;
  private failed: ((err: Error) => void) | null = null;

  constructor(public socket: net.Socket) {
    this.listen(socket);
  }

  listen(socket: net.Socket) {
    this.socket = socket;
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      this.buffer += chunk;
      this.drain();
    });
    socket.on("error", (err) => this.failed?.(err));
    socket.on("timeout", () => {
      this.failed?.(new Error("SMTP: the server stopped answering"));
      socket.destroy();
    });
  }

  /** Hand a whole reply to whoever waits: it ends on a line whose code is followed by a space (or nothing). */
  private drain() {
    const lines = this.buffer.split("\r\n");
    const end = lines.findIndex((line) => /^\d{3}(?: |$)/.test(line));
    if (end < 0 || !this.waiting) return;
    this.buffer = lines.slice(end + 1).join("\r\n");
    const done = this.waiting;
    this.waiting = null;
    done({ code: Number(lines[end]!.slice(0, 3)), text: lines.slice(0, end + 1).map((l) => l.slice(4)).join("\n") });
  }

  read(): Promise<{ code: number; text: string }> {
    return new Promise((resolve, reject) => {
      this.waiting = resolve;
      this.failed = reject;
      this.drain();
    });
  }

  /** Send a command and expect one of the codes back; the reply otherwise is the error. */
  async say(line: string | null, ok: number[], shown = line): Promise<string> {
    if (line !== null) this.socket.write(`${line}\r\n`);
    const reply = await this.read();
    if (!ok.includes(reply.code)) throw new Error(`SMTP: ${shown ?? "greeting"} was refused (${reply.code} ${reply.text})`);
    return reply.text;
  }
}

const connect = (secure: boolean, host: string, port: number, timeoutMs: number) =>
  new Promise<net.Socket>((resolve, reject) => {
    const socket = secure ? tls.connect({ host, port, servername: net.isIP(host) ? undefined : host }) : net.connect({ host, port });
    socket.setTimeout(timeoutMs);
    socket.once(secure ? "secureConnect" : "connect", () => resolve(socket));
    socket.once("error", reject);
  });

const upgrade = (socket: net.Socket, host: string) =>
  new Promise<tls.TLSSocket>((resolve, reject) => {
    const secured = tls.connect({ socket, servername: net.isIP(host) ? undefined : host }, () => resolve(secured));
    secured.once("error", reject);
  });

/** Send one mail over `smtpUrl`. Resolves once the server accepts it (250 after DATA); throws on any refusal. */
export async function smtpSend(smtpUrl: string, mail: SmtpMail, { timeoutMs = 30_000 } = {}): Promise<void> {
  const url = new URL(smtpUrl);
  const implicitTls = url.protocol === "smtps:";
  if (!implicitTls && url.protocol !== "smtp:") throw new Error("SMTP_URL starts smtp:// or smtps://");
  const host = url.hostname;
  const port = Number(url.port) || (implicitTls ? 465 : 587);
  const user = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  const recipients = (Array.isArray(mail.to) ? mail.to : [mail.to]).map(addressOf);

  const talk = new Conversation(await connect(implicitTls, host, port, timeoutMs));
  try {
    await talk.say(null, [220]);
    const features = await talk.say("EHLO fennec", [250]);
    let secure = implicitTls;
    if (!secure && /^STARTTLS\b/im.test(features)) {
      await talk.say("STARTTLS", [220]);
      talk.socket.removeAllListeners("data");
      const secured = await upgrade(talk.socket, host);
      secured.setTimeout(timeoutMs);
      talk.listen(secured);
      await talk.say("EHLO fennec", [250]);
      secure = true;
    }
    if (user) {
      if (!secure && !LOOPBACK.has(host)) throw new Error(`SMTP: ${host} offers no TLS, so the password is not sent`);
      await talk.say(`AUTH PLAIN ${Buffer.from(`\0${user}\0${password}`, "utf8").toString("base64")}`, [235], "AUTH PLAIN");
    }
    await talk.say(`MAIL FROM:<${addressOf(mail.from)}>`, [250]);
    for (const to of recipients) await talk.say(`RCPT TO:<${to}>`, [250, 251]);
    await talk.say("DATA", [354]);
    // A line that starts with a dot gets a second one, so it never ends the message early.
    const body = mimeMessage(mail).replace(/^\./gm, "..");
    await talk.say(`${body}${body.endsWith("\r\n") ? "" : "\r\n"}.`, [250], "the message");
    talk.socket.write("QUIT\r\n");
  } finally {
    talk.socket.end();
  }
}
