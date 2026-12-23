import { destinations } from "@/lib/db/schema";
import { PRACTICE_HOST } from "@/lib/destinations/checks";
import { sealAddress } from "@/lib/destinations/seal";
import { practiceOn } from "@/lib/destinations/transport";
import type { SeedCtx } from "./ctx";

const DAY_MS = 24 * 3_600_000;

/**
 * Both post to the practice receiver, so nothing leaves the box: on while `DESTINATIONS_FAKE_DIR` is
 * set, else off. Made by name, so a second run changes nothing.
 */
export async function seedListeningDestinations({ db, tamsin, now }: SeedCtx): Promise<void> {
  const have = await db.select({ id: destinations.id, name: destinations.name }).from(destinations);
  if (have.some((d) => d.name === "#marketing")) return;
  const state = practiceOn() ? "on" : "off";
  const made = [
    { id: "dst_demo_marketing01", kind: "slack" as const, name: "#marketing", hint: "practice receiver, ends rk01" },
    { id: "dst_demo_ops00000001", kind: "teams" as const, name: "Larkmoor ops", hint: "practice receiver, ends ps01" },
  ];
  for (const d of made) {
    await db.insert(destinations).values({
      id: d.id,
      kind: d.kind,
      name: d.name,
      addressSealed: sealAddress(d.id, `https://${PRACTICE_HOST}/${d.kind}/${d.id}`),
      addressHint: d.hint,
      state,
      createdBy: tamsin.id,
      createdAt: new Date(now.getTime() - 9 * DAY_MS),
      updatedAt: new Date(now.getTime() - 9 * DAY_MS),
    });
  }
}
