/**
 * An app's one door to the rest of the suite. Nothing is parsed before the signature holds, and the sender is the
 * app whose secret signed, never the one the body names. What a person may see is the handler's to decide.
 */
import type { AppId } from "../contracts/events.ts";
import { verifyPairRequest } from "../contracts/door.ts";
import { DEFAULT_MAX_SKEW_SECONDS, TIMESTAMP_HEADER } from "../contracts/signed-request.ts";
import { SUITE_APP_HEADER } from "../contracts/suite-graph.ts";
import { exceedsShapeLimits, readCapped } from "../http/body.ts";
import { rateLimit } from "../http/rate-limit.ts";
import { SUITE_CALL_PATH, SUITE_DOOR_HEADER, suiteEnvelopeSchema, type SuiteMessage } from "./message.ts";

/** Past any message but a whole meeting's (`maxBytes`). */
const MAX_BYTES = 256 * 1024;

/** The message's answer, or a refusal of its own (`refuse`). */
type Reply<Answer> = Answer | Response;

export interface SuiteAnswer {
  message: SuiteMessage<unknown, unknown>;
  handle: (data: unknown, from: AppId, secret: string) => Promise<unknown>;
}

/** One message this app answers, and how. `secret` is the one the call was signed with, for a key derived from it. */
export function answers<Ask, Answer>(message: SuiteMessage<Ask, Answer>, handle: (data: Ask, from: AppId, secret: string) => Reply<Answer> | Promise<Reply<Answer>>): SuiteAnswer {
  return { message: message as SuiteMessage<unknown, unknown>, handle: async (data, from, secret) => handle(data as Ask, from, secret) };
}

/** A refusal in the words every door uses: a status and a code. */
export const refuse = (error: string, status: number): Response => Response.json({ error }, { status });

export interface SuiteDoorOptions {
  app: AppId;
  /** The secret shared with an app, as it is now (both, while one is being replaced); null when the two are not connected. */
  secretOf: (from: AppId) => string | readonly string[] | null | undefined;
  answers: readonly SuiteAnswer[];
  /** The longest call this app takes, where 256 KB is too short. */
  maxBytes?: number;
  now?: () => Date;
}

/**
 * The ids of calls that changed something, for as long as their signature could hold. In memory: each app serves
 * the web from one process. A restart forgets them, so a call signed before this process began is refused.
 */
function onceOnly() {
  const seen = new Map<string, number>();
  let swept = 0;
  return (id: string, signedAt: number, now: number): boolean => {
    const began = Date.now() - process.uptime() * 1000;
    // The stamp is in whole seconds.
    if (signedAt + 1000 <= began) return false;
    if (now - swept > 60_000) {
      swept = now;
      for (const [key, until] of seen) if (until <= now) seen.delete(key);
    }
    if ((seen.get(id) ?? 0) > now) return false;
    // A signature stamped up to the skew ahead holds until twice the skew from now.
    seen.set(id, now + 2 * DEFAULT_MAX_SKEW_SECONDS * 1000 + 1000);
    return true;
  };
}

const stamped = (response: Response): Response => {
  response.headers.set(SUITE_DOOR_HEADER, "1");
  response.headers.set("cache-control", "no-store");
  return response;
};

export function suiteDoor(options: SuiteDoorOptions): (request: Request) => Promise<Response> {
  const byName = new Map(options.answers.map((answer) => [answer.message.name, answer]));
  const isNew = onceOnly();

  const answer = async (request: Request): Promise<Response> => {
    const now = options.now?.() ?? new Date();
    const from = request.headers.get(SUITE_APP_HEADER) as AppId | null;
    const secrets = from ? [options.secretOf(from) ?? []].flat().filter(Boolean) : [];
    if (!from || secrets.length === 0) return refuse("not_configured", 404);

    const bytes = await readCapped(request, options.maxBytes ?? MAX_BYTES);
    if (!bytes) return refuse("too_large", 413);
    const rawBody = new TextDecoder().decode(bytes);
    const checks = secrets.map((secret) => verifyPairRequest({ path: SUITE_CALL_PATH, rawBody, headers: request.headers, secret, now: () => now }));
    const signedWith = secrets[checks.findIndex((check) => check.ok)];
    if (!signedWith) return refuse((checks[0] as { code: string }).code, 401);

    let sent: unknown;
    try {
      sent = JSON.parse(rawBody);
    } catch {
      return refuse("bad_body", 400);
    }
    const envelope = exceedsShapeLimits(sent) ? null : suiteEnvelopeSchema.safeParse(sent);
    if (!envelope?.success) return refuse("bad_body", 400);
    const { to, id, message, data } = envelope.data;
    if (to !== options.app || envelope.data.from !== from) return refuse("wrong_app", 403);

    const known = byName.get(message);
    if (!known) return refuse("unknown_message", 404);
    if (!known.message.from.includes(from)) return refuse("not_allowed", 403);
    const { perMinute } = known.message;
    if (perMinute && !rateLimit(`suite:${options.app}:${message}`, from, { max: perMinute, windowMs: 60_000 })) return refuse("rate_limited", 429);
    const ask = known.message.ask.safeParse(data);
    if (!ask.success) return refuse("bad_body", 400);
    if (known.message.changes && !isNew(`${from}:${id}`, Number(request.headers.get(TIMESTAMP_HEADER)) * 1000, now.getTime())) return refuse("replayed", 409);

    const reply = await known.handle(ask.data, from, signedWith);
    if (reply instanceof Response) return reply;
    if (!known.message.answer) return Response.json(reply);
    const said = known.message.answer.safeParse(reply);
    if (!said.success) throw new Error(`${options.app} answered ${message} with something the message does not carry`);
    return Response.json(said.data);
  };
  return async (request) => stamped(await answer(request));
}
