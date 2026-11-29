import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

// jsdom ships no window.CSS — user-event's radio-group arrow walker calls CSS.escape.
// Spec-faithful CSSOM serialization (https://drafts.csswg.org/cssom/#serialize-an-identifier).
function cssEscape(value: string): string {
  const s = String(value);
  const first = s.charCodeAt(0);
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x0000) { out += "�"; continue; }
    if ((c >= 0x0001 && c <= 0x001f) || c === 0x007f
      || (i === 0 && c >= 0x0030 && c <= 0x0039)
      || (i === 1 && c >= 0x0030 && c <= 0x0039 && first === 0x002d)) { out += `\\${c.toString(16)} `; continue; }
    if (i === 0 && s.length === 1 && c === 0x002d) { out += `\\${s[i]}`; continue; }
    if (c >= 0x0080 || c === 0x002d || c === 0x005f
      || (c >= 0x0030 && c <= 0x0039) || (c >= 0x0041 && c <= 0x005a) || (c >= 0x0061 && c <= 0x007a)) { out += s[i]; continue; }
    out += `\\${s[i]}`;
  }
  return out;
}
// Guarded: budget.test.ts runs in the node environment, where no window exists.
if (typeof window !== "undefined" && !window.CSS) (window as { CSS?: { escape(value: string): string } }).CSS = { escape: cssEscape };

afterEach(() => { cleanup(); });
