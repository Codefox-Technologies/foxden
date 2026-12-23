import type { AppId } from "@codefox/shared/contracts/events.ts";
import { suiteFetch } from "@codefox/shared/suite/call.ts";
import type { SuiteMessage } from "@codefox/shared/suite/message.ts";

/**
 * One message through the product's suite door (`@codefox/shared/suite/door.ts`), signed with that product's
 * feed secret. A product whose build has no door for the message answers `no_door` (404).
 */
export interface Asked {
  app: AppId;
  origin: string;
  secret: string;
}

/** Throws what `fetch` throws. `older` is the earlier address of a build with no door; `timeoutMs` covers both tries. */
export async function askProduct<Ask, Answer>(
  { app, origin, secret }: Asked,
  message: SuiteMessage<Ask, Answer>,
  data: Ask,
  timeoutMs: number,
  { older, fetchImpl = fetch }: { older?: () => { url: string; init?: RequestInit }; fetchImpl?: typeof fetch } = {},
): Promise<Response> {
  const signal = AbortSignal.timeout(timeoutMs);
  const response = await suiteFetch(message, data, { from: "management", to: app, peer: { origin, secret }, signal, fetchImpl });
  if (response) return response;
  if (!older) return Response.json({ error: "no_door" }, { status: 404 });
  const { url, init } = older();
  // Never follow a redirect: a product whose session gate catches this path answers with its sign-in page.
  return fetchImpl(url, { ...init, cache: "no-store", redirect: "manual", signal });
}
