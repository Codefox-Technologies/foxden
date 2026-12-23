import { POSTMARK_METADATA, postmarkServer, postmarkStream, sendPostmarkEmail } from "@codefox/shared/email/postmark.ts";
import type { ServiceSecrets } from "../box";
import { postmarkTags } from "../tagging";
import { refusedCheck } from "./ses";
import { deliveryFetch } from "./seams";
import type { CheckFound, Driver } from "./types";

/** Its limits: ten fields, names of 20, values of 80. */
export function postmarkMetadata(tags: { name: string; value: string }[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const t of tags) {
    if (Object.keys(out).length >= POSTMARK_METADATA.fields) break;
    if (t.name.length <= POSTMARK_METADATA.name && t.value.length <= POSTMARK_METADATA.value) out[t.name] = t.value;
  }
  return out;
}

const token = (secrets: ServiceSecrets) => ({ token: secrets.server_token ?? "", fetcher: deliveryFetch() });

export const postmarkDriver: Driver = {
  async send(service, secrets, msg) {
    const type = msg.tags.find((t) => t.name === "email_type")?.value;
    const { messageId } = await sendPostmarkEmail(
      { from: msg.from, to: msg.to, subject: msg.subject, html: msg.html, text: msg.text, replyTo: msg.replyTo, headers: msg.headers, byPerson: msg.byPerson },
      { ...token(secrets), stream: service.settings.stream ?? "", tag: type, metadata: postmarkMetadata(Object.entries(postmarkTags(msg.tags)).map(([name, value]) => ({ name, value }))) },
    );
    return { outcome: "delivered_pending", messageId };
  },

  async check(service, secrets): Promise<CheckFound> {
    try {
      const server = await postmarkServer(token(secrets));
      const stream = await postmarkStream(service.settings.stream ?? "", token(secrets));
      const facts = { server: server.name, delivery_type: server.deliveryType, stream_type: stream?.type ?? null, unsubscribe: stream?.unsubscribeHandling ?? null };
      if (!stream || stream.archived) return { ok: false, cause: "setup", words: `This Postmark server has no stream called ${service.settings.stream}.`, maxRate: null, facts };
      return { ok: true, words: `Postmark answered: the ${stream.type ?? ""} stream ${stream.id}.`, maxRate: null, facts };
    } catch (error) {
      return refusedCheck(error, "Postmark");
    }
  },
};
