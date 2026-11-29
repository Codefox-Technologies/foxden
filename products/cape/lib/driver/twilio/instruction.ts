import type { InstructionIdentity } from "@/lib/driver/types";

/**
 * Identity from a verified Twilio instruction request, as the worker reads it
 * back from the receipt (OB-6 / 9L A3: the SDK authenticates sets of values,
 * so a repeated field is refused rather than letting ordering choose the
 * account, call or tenant). Moved out of `lib/worker/service.ts`; the error
 * names are unchanged.
 */
const CALL_SID = /^CA[0-9a-fA-F]{32}$/;

export const twilioInstruction: InstructionIdentity = {
  inbound(body, scope) {
    const params = new URLSearchParams(body);
    for (const name of ["AccountSid", "CallSid", "To", "Direction"]) if (params.getAll(name).length !== 1) throw new Error("ambiguous_identity");
    if (params.get("AccountSid") !== scope || params.get("Direction") !== "inbound" || !CALL_SID.test(params.get("CallSid")!)) throw new Error("invalid_inbound_identity");
    return { callId: params.get("CallSid")!, to: params.get("To")!, from: params.getAll("From").length === 1 ? params.get("From") : null };
  },
  menu(body, scope) {
    const params = new URLSearchParams(body);
    for (const name of ["AccountSid", "CallSid"]) if (params.getAll(name).length !== 1) throw new Error("ambiguous_identity");
    if (params.getAll("Digits").length > 1) throw new Error("ambiguous_digits");
    if (params.get("AccountSid") !== scope || !CALL_SID.test(params.get("CallSid")!)) throw new Error("invalid_menu_identity");
    return { callId: params.get("CallSid")!, digits: params.get("Digits") || null };
  },
  agentJoin(body, scope, joinApp) {
    const params = new URLSearchParams(body);
    const from = params.get("From") ?? "";
    if (!joinApp || params.get("AccountSid") !== scope || params.get("ApplicationSid") !== joinApp ||
        params.get("Direction") !== "inbound" || !CALL_SID.test(params.get("CallSid") ?? "") || !from.startsWith("client:")) throw new Error("invalid_agent_identity");
    return { callId: params.get("CallSid")!, identity: from.slice("client:".length) };
  },
};
