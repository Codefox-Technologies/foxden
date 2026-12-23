import { and, isNull, ne } from "drizzle-orm";
import { socialAccounts, watchItems } from "@/lib/db/schema";
import { rollUpRange } from "@/lib/listening/rollup";
import { createWatchItem, type WatchInput } from "@/lib/listening/watch";
import type { SeedCtx } from "./ctx";
import { seedListeningAi } from "./listening-ai";
import { seedListeningIdeas } from "./listening-ideas";
import { seedListeningMore } from "./listening-more";
import { seedListeningDestinations } from "./listening-destinations";
import { seedInbox } from "./listening-inbox";
import { seedOwnChannels } from "./listening-own";
import { seedReplies } from "./listening-replies";
import { seedListeningSources } from "./listening-sources";

/**
 * Made by name, so a second run changes nothing. Every handle is on a reserved .example domain and every
 * outlet and person is made up.
 */
export async function seedListening(ctx: SeedCtx): Promise<void> {
  await seedWatchList(ctx);

  await seedListeningSources(ctx);
  await seedListeningAi(ctx);
  await seedListeningDestinations(ctx);

  await seedInbox(ctx);
  await seedOwnChannels(ctx);
  await seedReplies(ctx);
  await seedListeningIdeas(ctx);
  await seedListeningMore(ctx);
  await seedMentionDays(ctx);
}

const DAY_MS = 86_400_000;

/**
 * Once every part has stored what it heard, or the mentions that come after the sources' roll-up are
 * counted only by the next run.
 */
export async function seedMentionDays({ db, now }: Pick<SeedCtx, "db" | "now">): Promise<void> {
  const today = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  await rollUpRange(db, new Date(today - 35 * DAY_MS), new Date(today + DAY_MS));
}

/** An item there already stays as it is. */
export async function seedWatchList({ db, tamsin }: SeedCtx): Promise<void> {
  const have = new Set((await db.select({ name: watchItems.name }).from(watchItems)).map((r) => r.name));
  const accounts = await db.select({ id: socialAccounts.id }).from(socialAccounts).where(and(isNull(socialAccounts.ownerId), ne(socialAccounts.state, "disconnected")));
  const items: WatchInput[] = [
    {
      kind: "company",
      name: "Larkmoor Supply Co.",
      terms: ["Larkmoor", "larkmoor-supply.example", "@larkmoor-supply.example", "@larkmoor@social.larkmoor-supply.example"],
      rule_out: ["Larkmoor Hotel"],
      account_ids: accounts.map((a) => a.id),
    },
    { kind: "product", name: "Bay racking", terms: ['"Larkmoor bay racking"', '"Columbus showroom"'] },
    { kind: "rival", name: "Northbay Storage", terms: ['"Northbay Storage"', "northbay-storage.example"] },
    { kind: "rival", name: "RackRight", terms: ["RackRight"] },
    { kind: "topic", name: "Racking safety", terms: ['"racking inspection"', "#warehousesafety"] },
  ];
  for (const item of items) {
    if (have.has(String(item.name))) continue;
    const made = await createWatchItem(db, tamsin, item);
    if ("error" in made) throw new Error(`Watch list, ${String(item.name)}: ${made.error}`);
  }
}
