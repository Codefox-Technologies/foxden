import type { User } from "@/lib/auth/session";
import { aiReady } from "@/lib/ai/client";
import type { DbOrTx } from "@/lib/db/client";
import { adminSighting } from "@/lib/studio/material/screen-presence";
import { getStudioSettings, sourceStates } from "@/lib/studio/settings";
import { growthSources, readSource } from "@/lib/studio/sources";
import type { PickTab } from "@/components/studio/press/MaterialPicker";
import type { PressSource } from "@/components/studio/press/sources";

const TAB_OF = { calls: "call", meetings: "meeting", pages: "page" } as const;

/** Null while the studio would not draft (AI off, or the gateway would not serve `best`). */
export async function composerStudio(db: DbOrTx, user: User, from?: string | null): Promise<{ inbox?: string; tabs: PickTab[]; from: PressSource | null } | null> {
  if (!(await aiReady("best"))) return null;
  const reachable = sourceStates(await getStudioSettings(db)).filter((s) => s.connected && s.on);
  const tabs: PickTab[] = [...reachable.map((s) => TAB_OF[s.source]), "inside", "quote"];
  let source: PressSource | null = null;
  if (from) {
    const read = await readSource(db, user, from);
    if (!("error" in read)) {
      const listed = (await growthSources(db, user, { limit: 200 })).find((s) => s.id === read.id);
      source = { id: read.id, kind: read.kind === "page" ? "growth-page" : (read.kind as PressSource["kind"]), title: read.title, sub: listed?.kind === "page" ? "A live page" : read.kind === "campaign" ? "A sent email" : "A post" };
    }
  }
  const inbox = adminSighting()?.inbox;
  return { ...(inbox ? { inbox } : {}), tabs, from: source };
}
