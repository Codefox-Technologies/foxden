/**
 * What a key does in a review. A held key repeats: R, B and Enter act once per press, so holding one never
 * releases or sends back the next ask too (`hold`: the repeat is swallowed). J, K and the arrows repeat, as moving
 * does.
 */
export type ReviewKeyAct = "release" | "sendBack" | "next" | "previous" | "hold";

export function reviewKey(event: { key: string; repeat?: boolean }): ReviewKeyAct | null {
  const key = event.key;
  if (key === "r" || key === "R") return event.repeat ? "hold" : "release";
  if (key === "b" || key === "B") return event.repeat ? "hold" : "sendBack";
  if (key === "Enter") return event.repeat ? "hold" : null;
  if (key === "j" || key === "ArrowDown") return "next";
  if (key === "k" || key === "ArrowUp") return "previous";
  return null;
}
