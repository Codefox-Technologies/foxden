import { segmentChoices } from "@/lib/audience/segments";
import type { DbOrTx } from "@/lib/db/client";
import { segments } from "@/lib/db/schema";
import type { AdAccountPlatform } from "@/lib/db/schema";
import { audienceAccountChoices, platformLine } from "@/lib/paid/audiences";
import { PLATFORM_ORDER } from "@/lib/paid/platforms/limits";
import { inArray } from "drizzle-orm";
import { AD_CHANNEL } from "./marks";
import type { EditorAccount } from "./AudienceEditor";

export async function editorChoices(dbx: DbOrTx, keepSegmentId: string | null = null) {
  const live = await segmentChoices(dbx);
  const ids = [...new Set([...live.map((s) => s.id), ...(keepSegmentId ? [keepSegmentId] : [])])];
  const kinds = ids.length ? await dbx.select({ id: segments.id, name: segments.name, kind: segments.kind, count: segments.count }).from(segments).where(inArray(segments.id, ids)) : [];
  const accounts: EditorAccount[] = (await audienceAccountChoices(dbx)).map((a) => ({ ...a, channel: AD_CHANNEL[a.platform] }));
  // Zernio's region note only where an account of that platform is reached through Zernio, never for
  // practice ones.
  const platformLines = Object.fromEntries(PLATFORM_ORDER.map((p) => [p, platformLine(p, accounts.some((a) => a.platform === p && !a.practice))])) as Record<AdAccountPlatform, string>;
  return { segments: ids.map((id) => kinds.find((k) => k.id === id)!).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name)), accounts, platformLines };
}
