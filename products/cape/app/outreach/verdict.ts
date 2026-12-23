import { ROW_REASON_WORDS, type PreviewNumber } from "@/lib/lists/types";
import { RULE_WORDS } from "@/lib/outbound/rule-words";

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

export function verdictWords(n: Pick<PreviewNumber, "active" | "inactiveReason" | "admission">): { tone: "ok" | "refused" | "off"; text: string } {
  if (!n.active) return { tone: "off", text: `Can’t be called from this list: ${n.inactiveReason ? lowerFirst(ROW_REASON_WORDS[n.inactiveReason]) : "it was set aside when the list was loaded."}` };
  if (n.admission?.verdict === "refused") return { tone: "refused", text: `Not now: ${lowerFirst(RULE_WORDS[n.admission.reasons[0]] ?? "Calling isn’t allowed at the moment.")}` };
  return { tone: "ok", text: "Can be called now" };
}
