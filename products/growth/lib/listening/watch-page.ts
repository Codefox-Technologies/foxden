import { aiReady } from "@/lib/ai/client";
import type { DbOrTx } from "@/lib/db/client";
import { getListeningSettings } from "./settings";
import { languageChoices } from "./terms";
import { companyAccounts, sourceChoices } from "./watch";

export async function watchFormChoices(dbx: DbOrTx) {
  const [accounts, sources, settings] = await Promise.all([companyAccounts(dbx), sourceChoices(dbx), getListeningSettings(dbx)]);
  return { accounts, sources, intents: settings.intents, languages: languageChoices(), aiReads: settings.aiOn && (await aiReady("fast")) };
}
