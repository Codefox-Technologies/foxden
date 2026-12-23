import { cache } from "react";
import { cookies } from "next/headers";
import { getDb } from "@/lib/db/client";
import { organisations } from "@/lib/db/schema";
import { DOOR_PATH } from "@/lib/door/people";
import { DOOR_COOKIE, doorVisitor } from "@/lib/door/session";
import { accentStyle, lookOf } from "@/lib/rooms/look";
import { organisationName } from "@/lib/rooms/rooms";
import type { Door } from "@/components/rooms/VisitorShell";

export const loadVisitor = cache(async () => doorVisitor(getDb(), (await cookies()).get(DOOR_COOKIE)?.value));

/** Whose door it is before anybody has signed in: the one organisation here, or nobody's where there are several. */
export const doorOrganisation = cache(async (): Promise<string | null> => {
  const who = await loadVisitor();
  if (who) return who.organisationId;
  const all = await getDb().select({ id: organisations.id }).from(organisations).limit(2);
  return all.length === 1 ? all[0]!.id : null;
});

/** The company's own look, as its rooms wear it. */
export const doorLook = (organisationId: string) => ({ id: "door", organisationId, lookSource: "org" as const, fennecDealId: null });

export const loadChrome = cache(async (): Promise<Door | null> => {
  const organisationId = await doorOrganisation();
  if (!organisationId) return null;
  const [look, organisation] = await Promise.all([lookOf(getDb(), doorLook(organisationId)), organisationName(getDb(), organisationId)]);
  const logo = look.logo ? { src: `${DOOR_PATH}/logo?v=${look.logo.sha256.slice(0, 12)}`, external: false } : look.logoUrl ? { src: look.logoUrl, external: true } : null;
  return { at: DOOR_PATH, accent: accentStyle(look.accent), name: look.name, organisation, logo };
});
