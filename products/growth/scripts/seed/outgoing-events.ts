import { eq } from "drizzle-orm";
import { destinationEvents, destinationPosts, destinations } from "@/lib/db/schema";
import { PRACTICE_HOST } from "@/lib/destinations/checks";
import { newSigningSecret, sealAddress, sealSecret } from "@/lib/destinations/seal";
import { practiceOn } from "@/lib/destinations/transport";
import { wordsOf, type EventType } from "@/lib/outgoing-events/catalogue";
import type { SeedCtx } from "./ctx";

const DAY_MS = 24 * 3_600_000;
const N8N = "dst_demo_n8n0000001";
const WAREHOUSE = "dst_demo_warehouse01";
const MARKETING = "dst_demo_marketing01";

/**
 * Run once every area has seeded. Made by name, so a second run changes nothing; nothing reaches anyone
 * (the practice receiver, or off).
 */
export async function seedOutgoingEvents({ db, tamsin, now }: SeedCtx): Promise<void> {
  const have = await db.select({ id: destinations.id, name: destinations.name }).from(destinations);
  if (have.some((d) => d.id === N8N)) return;
  const at = (days: number) => new Date(now.getTime() - days * DAY_MS);
  for (const d of [
    { id: N8N, name: "Larkmoor n8n", hint: "practice receiver, ends 0001", state: practiceOn() ? ("on" as const) : ("off" as const), failingSince: null as Date | null, lastError: null as string | null },
    { id: WAREHOUSE, name: "Warehouse scheduling", hint: "practice receiver, ends ng01", state: "failing" as const, failingSince: at(1.2), lastError: "The receiver had a problem of its own (503). Tried 8 times over a day." },
  ]) {
    await db.insert(destinations).values({
      id: d.id,
      kind: "webhook",
      name: d.name,
      addressSealed: sealAddress(d.id, `https://${PRACTICE_HOST}/webhook/${d.id}`),
      addressHint: d.hint,
      secretSealed: sealSecret(d.id, newSigningSecret()),
      secretHint: d.id.slice(-4),
      state: d.state,
      failingSince: d.failingSince,
      lastError: d.lastError,
      lastPostedAt: at(0.2),
      carriesEmail: true,
      carriesEmailBy: tamsin.id,
      carriesEmailAt: at(6),
      createdBy: tamsin.id,
      createdAt: at(12),
      updatedAt: at(6),
    });
  }
  const choose = async (destinationId: string, types: EventType[]) =>
    db.insert(destinationEvents).values(types.map((eventType) => ({ destinationId, eventType, chosenBy: tamsin.id, chosenAt: at(6) }))).onConflictDoNothing();
  await choose(N8N, ["growth.form.signed_up", "growth.contact.unsubscribed", "growth.contact.erased"]);
  await choose(WAREHOUSE, ["growth.campaign.sent", "growth.form.signed_up"]);
  if (have.some((d) => d.id === MARKETING)) await choose(MARKETING, ["growth.post.published", "growth.page.published"]);

  // Settled posts carry their sentence and how they went, never a body.
  const settled: Array<{ dest: string; type: EventType; days: number; state?: "posted" | "failed" | "dropped"; status?: number | null; reason?: string | null; attempts?: number }> = [
    ...Array.from({ length: 12 }, (_, i) => ({ dest: N8N, type: (["growth.form.signed_up", "growth.contact.unsubscribed", "growth.form.signed_up", "growth.contact.erased"] as const)[i % 4], days: 5.5 - i * 0.4 })),
    { dest: WAREHOUSE, type: "growth.campaign.sent", days: 2.5 },
    { dest: WAREHOUSE, type: "growth.form.signed_up", days: 1.9 },
    { dest: WAREHOUSE, type: "growth.form.signed_up", days: 1.2, state: "failed", status: 503, attempts: 8, reason: "The receiver had a problem of its own (503). Tried 8 times over a day." },
    { dest: WAREHOUSE, type: "growth.form.signed_up", days: 1.15, state: "dropped", status: null, reason: "Not sent: its destination was failing for a day." },
    { dest: WAREHOUSE, type: "growth.campaign.sent", days: 1.1, state: "dropped", status: null, reason: "Not sent: its destination was failing for a day." },
  ];
  for (const [i, p] of settled.entries()) {
    const when = at(p.days);
    await db.insert(destinationPosts).values({
      id: `dpo_demo_event${String(i + 1).padStart(5, "0")}`,
      destinationId: p.dest,
      source: "event",
      eventType: p.type,
      summary: wordsOf(p.type).label,
      body: null,
      state: p.state ?? "posted",
      attempts: p.attempts ?? 1,
      nextAt: when,
      status: p.status === undefined ? 200 : p.status,
      reason: p.reason ?? null,
      eventRef: `demo:${i + 1}`,
      createdAt: when,
      finishedAt: new Date(when.getTime() + 2_000),
    });
  }
  await db.update(destinations).set({ lastPostedAt: at(0.2) }).where(eq(destinations.id, N8N));
}
