import { asc, isNull } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";
import { isRefused } from "@/lib/access/manage";
import { conversionAccountChoices } from "@/lib/paid/conversions";
import { conversionTargets } from "@/lib/paid/targets";
import type { ConversionAccount } from "./ConversionEditor";
import { AD_CHANNEL } from "./marks";

/** The places are read through each account's route when the page opens: a read, it sends no one. */
export async function conversionChoices(db: Db): Promise<{ forms: Array<{ id: string; name: string }>; accounts: ConversionAccount[] }> {
  const [formRows, accounts] = await Promise.all([db.select({ id: forms.id, name: forms.name }).from(forms).where(isNull(forms.archivedAt)).orderBy(asc(forms.name)), conversionAccountChoices(db)]);
  const withTargets = await Promise.all(
    accounts.map(async (a): Promise<ConversionAccount> => {
      const listed = a.unavailable ? { error: a.unavailable } : await conversionTargets(db, a.id);
      return { id: a.id, platform: a.platform, channel: AD_CHANNEL[a.platform], name: a.name, practice: a.practice, unavailable: a.unavailable, targets: isRefused(listed) ? { error: listed.error } : "targets" in listed ? listed.targets.filter((t) => t.active).map((t) => ({ id: t.id, name: t.name })) : listed };
    }),
  );
  return { forms: formRows, accounts: withTargets };
}
