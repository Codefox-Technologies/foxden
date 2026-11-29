import { providerTelnyx } from "@/lib/config/provider";
import type { InstructionIdentity } from "@/lib/driver/types";
import { isJoinDestination } from "./agent-join-receipt";
import { telnyxIds } from "./fields";

/**
 * Identity from a verified TeXML instruction fetch, as the worker reads it
 * back from the receipt (OB-6 / 9L A3: every identity field exactly once, or
 * refused — the signature covers the set of values, not a choice between
 * them). The field set is the captured one (TX-E4: `AccountSid`,
 * `CallSid` `v3:…`, `ConnectionId` = the TeXML app, `Direction=inbound`, `From`,
 * `To`, …; no `SequenceNumber`). `scope` is the configured account; the app
 * check is here too because an account-wide signature proves the account, not
 * this environment's app.
 */
function ourApp(params: URLSearchParams): boolean {
  const app = providerTelnyx().credentials?.texmlAppId;
  return !!app && params.getAll("ConnectionId").length === 1 && params.get("ConnectionId") === app;
}

export const telnyxInstruction: InstructionIdentity = {
  inbound(body, scope) {
    const params = new URLSearchParams(body);
    for (const name of ["AccountSid", "CallSid", "To", "Direction", "ConnectionId"]) if (params.getAll(name).length !== 1) throw new Error("ambiguous_identity");
    if (params.get("AccountSid") !== scope || params.get("Direction") !== "inbound" || !telnyxIds.call(params.get("CallSid")) || !ourApp(params))
      throw new Error("invalid_inbound_identity");
    return { callId: params.get("CallSid")!, to: params.get("To")!, from: params.getAll("From").length === 1 ? params.get("From") : null };
  },
  /**
   * Slice 4: the menu's `<Gather action>` (or its trailing `<Redirect>`). The
   * OpenAPI `TexmlGatherWebhook` requires `AccountSid`, `CallSid`,
   * `CallSidLegacy`, `From`, `To` and has `Digits` "only present when input is
   * dtmf" — it lists no `ConnectionId`, which a Redirect's fetch would carry.
   * So `ConnectionId` is optional here but, when present, exactly once and our
   * TeXML app; the call id must be a Telnyx call id (`telnyxIds.call`: `v3:`, or
   * the `v2:` the OpenAPI example shows) bound to one of our customer legs
   * (the engine refuses anything else as `menu_call_unknown`). Unconfirmed on a
   * real call: the callback's actual field set.
   */
  menu(body, scope) {
    const params = new URLSearchParams(body);
    for (const name of ["AccountSid", "CallSid"]) if (params.getAll(name).length !== 1) throw new Error("ambiguous_identity");
    if (params.getAll("Digits").length > 1) throw new Error("ambiguous_digits");
    const connections = params.getAll("ConnectionId");
    if (params.get("AccountSid") !== scope || !telnyxIds.call(params.get("CallSid")) || (connections.length > 0 && !ourApp(params)))
      throw new Error("invalid_menu_identity");
    return { callId: params.get("CallSid")!, digits: params.get("Digits") || null };
  },
  /**
   * Slice 3 (G1 option A): the credential connection's parked-call fetch.
   * `joinApp` is that connection's id — an account-wide signature proves the
   * account, so the connection is checked here as the TeXML app is for inbound.
   *
   * **No device identity is asserted (`identity: null`).** The second real
   * browser call (14:16 UTC, spike inbox 479) proved `From` and
   * `FromSipUri` client-controlled: the console's `callerNumber: "cape-probe"`
   * arrived as `cape-probe@sip.telnyx.eu` in both, on Telnyx's EU edge. Nothing
   * else Telnyx sends names the credential, so on Telnyx the `X-Cape-Join`
   * token — random, single-use, short-lived, minted only to the authenticated
   * console session that accepted the offer — is the sole authority for which
   * session and offer the leg joins. The engine skips `identity_mismatch` for a
   * null identity; every other check (token, session, generation, owner, offer)
   * still applies. `From`/`FromSipUri` stay on the receipt as evidence only.
   * `ToSipUri` must name `cape-agent-join` (review E1 B1): an outside call into
   * the connection is addressed elsewhere, however live the token it carries.
   */
  agentJoin(body, scope, joinApp) {
    const params = new URLSearchParams(body);
    for (const name of ["AccountSid", "CallSid", "ConnectionId", "Direction", "ToSipUri"]) if (params.getAll(name).length !== 1) throw new Error("ambiguous_identity");
    if (!joinApp || params.get("Direction") !== "inbound" || params.get("AccountSid") !== scope || params.get("ConnectionId") !== joinApp || !telnyxIds.call(params.get("CallSid"))
      || !isJoinDestination(params.get("ToSipUri")))
      throw new Error("invalid_agent_identity");
    return { callId: params.get("CallSid")!, identity: null };
  },
};
