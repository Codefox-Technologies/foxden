import {
  SUITE_READ_REQUESTERS,
  parseSuiteMintRequest,
  readGranted,
  type SuiteMintError,
  type SuiteMintRequest,
  type SuiteReadRequester,
} from "@codefox/shared/contracts/suite-graph.ts";

/**
 * Only an app on `SUITE_READ_REQUESTERS` may ask for reader-bound tokens, only for what `SUITE_READ_GRANTS` gives it,
 * and anything more refuses the whole call before a token is minted.
 */

type MintCall =
  | { ok: true; requester: SuiteReadRequester; request: SuiteMintRequest }
  | { ok: false; error: SuiteMintError; status: number };

const isRequester = (app: string): app is SuiteReadRequester => (SUITE_READ_REQUESTERS as readonly string[]).includes(app);

/** Refused whole when any of it is more than the app is given. */
export function mintAsk(requester: string, json: unknown): MintCall {
  if (!isRequester(requester)) return { ok: false, error: "unknown_requester", status: 403 };
  const parsed = parseSuiteMintRequest(json);
  if (!parsed.ok) return { ok: false, error: "invalid_body", status: 400 };
  if (!parsed.request.asks.every((ask) => readGranted(requester, ask.op, ask.app))) return { ok: false, error: "not_granted", status: 403 };
  return { ok: true, requester, request: parsed.request };
}
