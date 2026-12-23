import { randomUUID } from "node:crypto";
import net from "node:net";
import tls from "node:tls";

/**
 * Written on node's own sockets rather than a mail library, one connection a mail; move to nodemailer if
 * the volume needs a pool. `smtp://` uses STARTTLS when the server offers it, `smtps://` TLS from the
 * first byte. A password never crosses an unencrypted connection, except to a relay on this machine.
 */
export interface SmtpMail {
  from: string;
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
  headers?: Record<string, string>;
  /** Where an answer goes, when it is not the sender's own address. */
  replyTo?: string;
  attachments?: Array<{ filename: string; content: Uint8Array; contentType: string }>;
  /** A letter from the team that wants a reply: it leaves without the automatic-mail headers (`finishMail`). */
  byPerson?: boolean;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** The bare address of "Name <a@b>" or "a@b". */
const addressOf = (value: string) => (/<([^<>]+)>\s*$/.exec(value)?.[1] ?? value).trim();

/** On one line, as an encoded word when it is not plain ASCII. */
function headerText(value: string): string {
  const line = value.replace(/[\r\n]+/g, " ");
  return /^[\x20-\x7e]*$/.test(line) ? line : `=?UTF-8?B?${Buffer.from(line, "utf8").toString("base64")}?=`;
}

function mailbox(value: string): string {
  const address = addressOf(value);
  const name = value.slice(0, value.lastIndexOf("<")).trim().replace(/^"|"$/g, "");
  return value.includes("<") && name ? `${headerText(name)} <${address}>` : address;
}

const base64Lines = (body: string | Uint8Array) => Buffer.from(body as string).toString("base64").replace(/.{1,76}/g, "$&\r\n");

function mimeMessage(mail: SmtpMail, now = new Date()): string {
  const to = Array.isArray(mail.to) ? mail.to : [mail.to];
  const domain = addressOf(mail.from).split("@")[1] ?? "localhost";
  const head = [
    `From: ${mailbox(mail.from)}`,
    `To: ${to.map(mailbox).join(", ")}`,
    ...(mail.replyTo ? [`Reply-To: ${mailbox(mail.replyTo)}`] : []),
    `Subject: ${headerText(mail.subject)}`,
    `Date: ${now.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${randomUUID()}@${domain}>`,
    "MIME-Version: 1.0",
    ...Object.entries(mail.headers ?? {}).map(([k, v]) => `${k.replace(/[^\x21-\x39\x3b-\x7e]/g, "")}: ${headerText(v)}`),
  ];
  const part = (type: string, body: string) => `Content-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${base64Lines(body)}`;
  const multipart = (kind: string, parts: string[]) => {
    const boundary = `fennec-${randomUUID()}`;
    return [`Content-Type: multipart/${kind}; boundary="${boundary}"`, "", ...parts.flatMap((p) => [`--${boundary}`, p]), `--${boundary}--`, ""].join("\r\n");
  };
  const words = mail.text ? multipart("alternative", [part("text/plain", mail.text), part("text/html", mail.html)]) : part("text/html", mail.html);
  const files = (mail.attachments ?? []).map((file) => {
    // Only what a quoted header value can hold.
    const name = file.filename.replace(/[^\w .()-]+/g, "_");
    return `Content-Type: ${file.contentType}; name="${name}"\r\nContent-Disposition: attachment; filename="${name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${base64Lines(file.content)}`;
  });
  return `${head.join("\r\n")}\r\n${files.length ? multipart("mixed", [words, ...files]) : words}`;
}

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

  /** A reply ends on a line whose code is followed by a space (or nothing). */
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

  /** The error is the reply itself. */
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

/** Resolves once the server accepts the mail (250 after DATA); throws on any refusal. */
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
    // A line that starts with a dot gets a second one, or it would end the message early.
    const body = mimeMessage(mail).replace(/^\./gm, "..");
    await talk.say(`${body}${body.endsWith("\r\n") ? "" : "\r\n"}.`, [250], "the message");
    talk.socket.write("QUIT\r\n");
  } finally {
    talk.socket.end();
  }
}
