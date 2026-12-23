import { TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";
import { SIGNATURE_HEADER } from "@codefox/shared/contracts/hmac.ts";
import { EVENT_ID_HEADER, EVENT_TYPE_HEADER } from "@codefox/shared/contracts/suite-events.ts";
import { signedHeaders } from "@codefox/shared/net/signature-profile.ts";
import { HEAD } from "@/lib/brand/head";
import type { DestinationKind } from "@/lib/db/schema/destinations";

/**
 * What a post says, and how each kind is sent it. A post may carry a person's name, address and words by default,
 * with a switch that leaves them out (`carriesPeople`). Never for a source whose own terms set a keeping rule
 * (LinkedIn's and Reddit's 48 hours): those posts carry only what Growth made (a rule's name, counts, times, ids, a
 * link into Growth). A copy sent out of Growth is beyond Forget and the keeping period, and the destinations page
 * says so. A post's `summary` stays ids and counts.
 */
export interface PostMessage {
  lines: string[];
  link?: { label: string; url: string };
  footer: string;
  /** A webhook's JSON beside `id`, `type`, `product` and `at`: ids, counts, the lines, and people's details where `carriesPeople`. */
  data: Record<string, unknown>;
}

/**
 * Whether a post may carry a person's name, address and words: yes by default; no where the switch leaves them out,
 * and never for a source whose own terms set how long its words may be kept (`keepHours`).
 */
export function carriesPeople(input: { keepHours: number | null; leaveOut?: boolean }): boolean {
  return input.keepHours === null && input.leaveOut !== true;
}

/** Slack reads `&`, `<` and `>` as its own: escaped, a name like `<!channel>` cannot ping a whole channel. */
export const slackEscape = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function renderBody(kind: DestinationKind, message: PostMessage, post: { id: string; type: string; at: Date }): string {
  if (kind === "slack") {
    const said = [...message.lines.map(slackEscape), ...(message.link ? [`<${slackEscape(message.link.url)}|${slackEscape(message.link.label)}>`] : [])].join("\n");
    return JSON.stringify({
      text: message.lines.map(slackEscape).join("\n"),
      blocks: [
        { type: "section", text: { type: "mrkdwn", text: said } },
        { type: "context", elements: [{ type: "mrkdwn", text: slackEscape(message.footer) }] },
      ],
    });
  }
  if (kind === "teams") {
    // One Adaptive Card, version 1.2: what Teams' "When a Teams webhook request is received" takes.
    return JSON.stringify({
      type: "message",
      attachments: [
        {
          contentType: "application/vnd.microsoft.card.adaptive",
          contentUrl: null,
          content: {
            $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
            type: "AdaptiveCard",
            version: "1.2",
            body: [...message.lines.map((text) => ({ type: "TextBlock", text, wrap: true })), { type: "TextBlock", text: message.footer, isSubtle: true, size: "Small", wrap: true }],
            actions: message.link ? [{ type: "Action.OpenUrl", title: message.link.label, url: message.link.url }] : [],
          },
        },
      ],
    });
  }
  return JSON.stringify({ id: post.id, type: post.type, product: "growth", at: post.at.toISOString(), ...message.data });
}

/**
 * The request's headers. A webhook's are signed exactly as the suite signs its events (`signEventDelivery`), so a
 * receiver checks these with `verifyEventDelivery` unchanged; `x-codefox-event-id` is the same on every try. Slack's
 * and Teams' addresses carry their own secret, so theirs are plain.
 */
export function postHeaders(kind: DestinationKind, body: string, post: { id: string; type: string }, secret: string | null, now: Date = new Date()): Record<string, string> {
  const agent = { "user-agent": HEAD.name };
  if (kind !== "webhook") return { "content-type": "application/json", ...agent };
  if (!secret) throw new Error("a webhook destination has no signing secret");
  return {
    ...signedHeaders({
      body,
      secret,
      now,
      headers: { "content-type": "application/json", [EVENT_ID_HEADER]: post.id, [EVENT_TYPE_HEADER]: post.type },
      profile: { kind: "timestamped", header: SIGNATURE_HEADER, timestampHeader: TIMESTAMP_HEADER },
    }),
    ...agent,
  };
}

export const SIGNATURE_HOWTO = `import { createHmac, timingSafeEqual } from "node:crypto";

// rawBody: the request's body exactly as it arrived; secret: the one shown to you once.
function checkPost(rawBody, headers, secret) {
  const at = headers["x-codefox-timestamp"];
  if (!/^\\d+$/.test(at ?? "") || Math.abs(Date.now() / 1000 - Number(at)) > 300) return false;
  const want = "sha256=" + createHmac("sha256", secret).update(\`\${at}.\${rawBody}\`).digest("hex");
  const got = String(headers["x-codefox-signature"] ?? "");
  return got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));
}`;
