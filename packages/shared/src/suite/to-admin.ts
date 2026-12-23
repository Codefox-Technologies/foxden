import type { AppId } from "../contracts/events.ts";
import { suiteFetch } from "./call.ts";
import type { SuiteMessage } from "./message.ts";

export interface AdminCall {
  app: AppId;
  /** Admin's origin. */
  origin: string;
  /** The app's own feed secret. */
  secret: string;
  signal: AbortSignal;
  now?: () => Date;
  fetchImpl?: typeof fetch;
}

/**
 * One message to Admin's door, and what it answered; `no_door` (404) when Admin is from before the message. `older` asks
 * such an Admin at its earlier address, inside the same `signal`: only for what decides who has access, which must not
 * stop on a server where Admin is updated last.
 */
export async function tellAdmin<Ask, Answer>(message: SuiteMessage<Ask, Answer>, data: Ask, call: AdminCall, older?: () => Promise<Response>): Promise<Response> {
  const { app, origin, secret, ...rest } = call;
  const said = await suiteFetch(message, data, { from: app, to: "management", peer: { origin, secret }, ...rest });
  if (!said) return older ? older() : Response.json({ error: "no_door" }, { status: 404 });
  // The older addresses say 403 to an app Admin holds no secret for, and their callers read a 404 as an older Admin.
  if (said.status !== 404) return said;
  const body = (await said.clone().json().catch(() => null)) as { error?: unknown } | null;
  return body?.error === "not_configured" ? Response.json(body, { status: 403 }) : said;
}
