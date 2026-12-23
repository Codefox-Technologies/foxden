import { GROWTH_CALLS_MAX, type GrowthCallFacts } from "@codefox/shared/contracts/growth-cape.ts";
import { askCapeCalls } from "./engine/cape";
import { capeLink } from "./practice-cape";

/**
 * The caller's notes are read from Cape as the person looking, each time a page is drawn, and never kept: Cape's own
 * rules decide every reading. A practice call is never asked of a real Cape, a real one never of the practice Cape.
 * Cape not answering: the page says nothing about notes.
 */
export interface CallToRead {
  callId: string;
  ref: string;
  practice: boolean;
}

const MAX_ASKS = 4;
const PAGE_WAIT_MS = 3_000;

export async function callNotesFor(viewerEmail: string | null, calls: CallToRead[], now: Date = new Date()): Promise<Map<string, GrowthCallFacts>> {
  const out = new Map<string, GrowthCallFacts>();
  const link = capeLink();
  if (!link || !viewerEmail) return out;
  const ours = calls.filter((c) => c.practice === (link.practice !== null));
  const pages: CallToRead[][] = [];
  for (let i = 0; i < ours.length && pages.length < MAX_ASKS; i += GROWTH_CALLS_MAX) pages.push(ours.slice(i, i + GROWTH_CALLS_MAX));
  const answers = await Promise.all(pages.map((p) => askCapeCalls({ viewerEmail, calls: p.map((c) => ({ callId: c.callId, ref: c.ref })) }, now, PAGE_WAIT_MS)));
  for (const a of answers) if (a && a !== "not_offered") for (const c of a.calls) out.set(c.callId, c);
  return out;
}
