import type { Refused } from "@/lib/access/manage";
import type { DraftLeftOut } from "@/lib/db/schema";
import { DRAFT_REFUSE, SIGHTING_COPY, SOURCE_WORDS } from "../words";
import { getDb } from "@/lib/db/client";
import { getStudioSettings, mayRead } from "../settings";
import { parseMaterialId, readMaterial, SOURCE_OF, type MaterialOptions } from "./client";
import type { ReadMaterial } from "./types";

const APP_WORDS = { recall: SOURCE_WORDS.meetings.app, cape: SOURCE_WORDS.calls.app, library: SOURCE_WORDS.pages.app } as const;

/**
 * Read now, as the person it is for. One they can no longer open, or whose product did not answer, is left out and
 * named with why; an id that is not material is refused.
 */
export async function readStudioMaterial(as: { id: string }, ids: string[], opts: MaterialOptions = {}): Promise<Refused | { material: ReadMaterial[]; leftOut: DraftLeftOut[] }> {
  const parsed = ids.map((id) => [id, parseMaterialId(id)] as const);
  if (parsed.some(([, p]) => !p)) return { error: DRAFT_REFUSE.notMaterial };
  const read = await Promise.all(parsed.map(async ([id, p]) => [id, p!, await readMaterial(as, id, opts)] as const));
  const material: ReadMaterial[] = [];
  const leftOut: DraftLeftOut[] = [];
  const settings = read.some(([, , m]) => m === "no_answer") ? await getStudioSettings(opts.db ?? getDb()) : null;
  for (const [id, p, m] of read) {
    // A mention gone, forgotten, or past the company's keeping period: its words are not there.
    if (p.app === "growth") {
      if (m && typeof m === "object") material.push(m);
      else leftOut.push({ material_id: id, why: m === "not_to_ai" ? "its source's terms keep what was written from AI" : "what they wrote is no longer kept" });
      continue;
    }
    // Not asked at all (Admin not connected, or the source switched off) is said as that, never as no answer.
    if (m === "not_allowed")
      leftOut.push({
        material_id: id,
        why:
          opts.presence?.kind === "unattended"
            ? "you have not let your routines read as you while you are away (your profile in Foxden Admin, Connections)"
            : // Signed in through Admin, but not confirmed in this browser: say that, never "not signed in".
              opts.presence?.kind === "session"
              ? SIGHTING_COPY.leftOut
              : "you are not signed in through Foxden Admin",
      });
    else if (m === "no_answer" && settings && !mayRead(settings, SOURCE_OF[p.app], opts.env, opts.raw)) leftOut.push({ material_id: id, why: `the studio does not read ${APP_WORDS[p.app]} now` });
    else if (m === "no_answer") leftOut.push({ material_id: id, why: `${APP_WORDS[p.app]} did not answer` });
    else if (m === null) leftOut.push({ material_id: id, why: "you cannot open it now" });
    else if (m !== "not_to_ai") material.push(m);
  }
  return { material, leftOut };
}
