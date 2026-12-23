import { eq } from "drizzle-orm";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema";
import { watcherAgent } from "./fetch";

/**
 * Whether the page reader's User-Agent names the company: never, unless a person chose it (`watch_names_company`).
 * The screen for it is gone; a choice made then still holds.
 */

export const companyAddress = (): string => new URL(env().BASE_URL).origin;

export async function namesCompany(dbx: DbOrTx): Promise<boolean> {
  const [row] = await dbx.select({ on: instanceSettings.watchNamesCompany }).from(instanceSettings).where(eq(instanceSettings.id, "default")).limit(1);
  return row?.on ?? false;
}

export async function agentFor(dbx: DbOrTx): Promise<string> {
  return watcherAgent((await namesCompany(dbx)) ? companyAddress() : null);
}
