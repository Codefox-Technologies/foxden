import { normaliseDialled, numberRefusal } from "@/lib/outbound/number";
import type { NumberLabel } from "./input";

/** The typed numbers as E.164, the first label kept for a number typed twice; or one issue per number Cape can't read. */
export function readNumbers(typed: { number: string; label?: NumberLabel }[], home: string):
  { ok: true; numbers: { e164: string; label: NumberLabel }[] } | { ok: false; issues: { path: string; message: string }[] } {
  const numbers: { e164: string; label: NumberLabel }[] = [];
  const issues: { path: string; message: string }[] = [];
  typed.forEach((t, index) => {
    const n = normaliseDialled(t.number, home);
    if (!n.ok) issues.push({ path: `numbers.${index}.number`, message: numberRefusal(home) });
    else if (!numbers.some(k => k.e164 === n.e164)) numbers.push({ e164: n.e164, label: t.label ?? "Mobile" });
  });
  return issues.length ? { ok: false, issues } : { ok: true, numbers };
}
