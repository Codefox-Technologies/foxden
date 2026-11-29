/**
 * Slack's Events API at `/api/slack/events`, for link cards (./unfurl.ts). What is checked, in order:
 *
 * 1. **Set up.** Without both `SLACK_BOT_TOKEN` and `SLACK_SIGNING_SECRET` (`slackUnfurls`) nothing is taken: 404.
 * 2. **The signature.** Slack's `v0=` signature over the raw body and its timestamp, in constant time, five minutes
 *    either way (`verifySlackSignature`, `@codefox/shared/integrations/slack-signature`). Anything else is 401, and
 *    nothing is read from the body before it holds.
 * 3. **The challenge.** Slack's `url_verification` is answered with its own challenge, so the request URL can be saved.
 * 4. **A `link_shared` event** with at least one link to this Library's pages (./links.ts) is queued as one
 *    `library.deliver.slack.unfurl` job keyed on the event's id, so Slack's retries and a replay inside the window
 *    queue nothing new. Nothing about a page is read here: the answer goes back within Slack's three seconds, and
 *    the lane decides which pages get a card. Every other event is answered 200 and ignored.
 */
import { verifySlackSignature } from "@codefox/shared/integrations/slack-signature";
import type { slackUnfurls } from "@/lib/config/env";
import { pageLinks } from "./links";
import type { UnfurlJob } from "./unfurl";

export interface SlackRequest {
  rawBody: string;
  timestamp: string | null;
  signature: string | null;
}

export interface SlackAnswer {
  status: 200 | 400 | 401 | 404;
  body: Record<string, unknown>;
}

export interface EventDeps {
  config: ReturnType<typeof slackUnfurls>;
  /** Queues the job, keyed so the same event twice is queued once. */
  enqueue(job: UnfurlJob, idempotencyKey: string): Promise<unknown>;
  now?: Date;
}

const EVENT_ID = /^Ev[A-Za-z0-9]{1,40}$/;
const SLACK_ID = /^[A-Za-z0-9._-]{1,120}$/;
const id = (v: unknown) => (typeof v === "string" && SLACK_ID.test(v) ? v : null);

export async function receiveSlackEvent(req: SlackRequest, deps: EventDeps): Promise<SlackAnswer> {
  const { config } = deps;
  if (!config) return { status: 404, body: { error: "not_set_up" } };
  const now = deps.now ?? new Date();
  const check = verifySlackSignature({ signingSecret: config.signingSecret, timestamp: req.timestamp, signature: req.signature, rawBody: req.rawBody, nowSeconds: Math.floor(now.getTime() / 1000) });
  if (check !== "ok") return { status: 401, body: { error: check } };
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(req.rawBody) as Record<string, unknown>;
  } catch {
    return { status: 400, body: { error: "not_json" } };
  }
  if (!body || typeof body !== "object") return { status: 400, body: { error: "not_json" } };
  if (body.type === "url_verification") {
    return typeof body.challenge === "string" && body.challenge.length <= 200 ? { status: 200, body: { challenge: body.challenge } } : { status: 400, body: { error: "no_challenge" } };
  }
  const event = body.event as Record<string, unknown> | undefined;
  if (body.type !== "event_callback" || event?.type !== "link_shared") return { status: 200, body: { ok: true } };
  const eventId = typeof body.event_id === "string" && EVENT_ID.test(body.event_id) ? body.event_id : null;
  const links = pageLinks(Array.isArray(event.links) ? event.links.map((l) => (l as { url?: unknown } | null)?.url) : [], config.baseUrl);
  if (!eventId || !links.length) return { status: 200, body: { ok: true } };
  await deps.enqueue(
    { eventId, channel: id(event.channel), ts: id(event.message_ts), unfurlId: id(event.unfurl_id), source: id(event.source), links, at: now.toISOString() },
    `slack-unfurl:${eventId}`,
  );
  return { status: 200, body: { ok: true } };
}
