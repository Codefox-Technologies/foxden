import type { AppId } from "../contracts/events.ts";
import { suiteCall, suiteFetch } from "../suite/call.ts";
import { suiteDoor, type SuiteAnswer } from "../suite/door.ts";
import type { SuiteMessage } from "../suite/message.ts";

/**
 * Another app's real suite door as a `fetch`, holding `secret` and answering `answers`, so a test also proves the
 * signature, the sender and the shapes. A handler that returns a 502 `Response` is an app that is down.
 */
export function standInDoor(app: AppId, secret: string, answers: readonly SuiteAnswer[]): typeof fetch {
  const door = suiteDoor({ app, secretOf: () => secret, answers });
  return (async (input, init) => door(new Request(input, init))) as typeof fetch;
}

/** Asks an app's own door as another app: `secrets` holds the one each shares with it. */
export function askerOf(door: (request: Request) => Promise<Response>, to: AppId, secrets: Partial<Record<AppId, string>>) {
  const fetchImpl = (async (input, init) => door(new Request(input, init))) as typeof fetch;
  return <Ask, Answer>(from: AppId, message: SuiteMessage<Ask, Answer>, data: Ask, secret = secrets[from]!) =>
    suiteCall(message, data, { from, to, peer: { origin: "http://localhost", secret }, timeoutMs: 15_000, fetchImpl });
}

/** Asks an app's own door as Admin, whose feed secret for it is `secret`: the door's answer, unread. */
export function adminAsks(door: (request: Request) => Promise<Response>, to: AppId, secret: string) {
  const fetchImpl = (async (input, init) => door(new Request(input, init))) as typeof fetch;
  return async <Ask, Answer>(message: SuiteMessage<Ask, Answer>, data: Ask, as = secret): Promise<Response> => {
    const answer = await suiteFetch(message, data, { from: "management", to, peer: { origin: "http://localhost", secret: as }, signal: AbortSignal.timeout(15_000), fetchImpl });
    if (!answer) throw new Error(`${to} has no door for ${message.name}`);
    return answer;
  };
}
