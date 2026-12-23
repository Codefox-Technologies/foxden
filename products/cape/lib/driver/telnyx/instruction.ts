import { providerTelnyx } from "@/lib/config/provider";
import type { InstructionIdentity } from "@/lib/driver/types";
import { isJoinDestination } from "./agent-join-receipt";
import { telnyxIds } from "./fields";

/**
 * Identity from a verified TeXML instruction fetch: every identity field exactly once, or refused. The app check is here too because an account-wide
 * signature proves the account, not this environment's app.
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
   * `ConnectionId` is optional here (the Gather webhook's spec does not list it) but, when present, must occur once and be our TeXML app. The call id
   * must be bound to one of our customer legs, or the engine refuses it as `menu_call_unknown`.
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
   * The credential connection's parked-call fetch; `joinApp` is that connection's id. No device identity is asserted (`identity: null`): `From` and
   * `FromSipUri` are client-controlled, so the `X-Cape-Join` token is the sole authority. `ToSipUri` must name `cape-agent-join`: an outside call into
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
