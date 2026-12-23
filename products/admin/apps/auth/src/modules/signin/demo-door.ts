import { eq, sql } from "drizzle-orm";
import { env } from "@/config/env";
import type { Db } from "@/db/client";
import { identities } from "@/db/schema";
import { clientIp, limiterKey, rateLimiter } from "@/modules/device/rate-limit";
import { findByEmail, type IdentityRow } from "@/modules/identities/service";
import { getOrg } from "@/modules/orgs/service";
import type { HeaderBag } from "@codefox/shared/http/client-ip.ts";

/**
 * The playground's shared demo: anybody may enter as its demo person. On only while `ADMIN_DEMO_SIGNIN_EMAIL`
 * names that person. The visitor (`isDemoVisitor`) sees the workspace, never the box itself, and no form that
 * changes sign-in, email, AI keys, products or the server (`maySetUp`). Over MCP every write refuses them
 * unless the tool is marked `demoMayUse`.
 * It makes nobody: the address must already be an active person here. It writes no `last_login_method`, so it
 * never counts as the proof the setup link's window waits for.
 */

/** Also `null` without `ADMIN_PLAYGROUND=on`. */
export function demoDoorEmail(): string | null {
  const config = env();
  return config.ADMIN_PLAYGROUND === "on" ? (config.ADMIN_DEMO_SIGNIN_EMAIL ?? null) : null;
}

interface DemoPersona {
  email: string;
  role: string;
}

export function demoPersonas(): DemoPersona[] {
  const raw = env().ADMIN_DEMO_PERSONAS;
  if (!raw || demoDoorEmail() === null) return [];
  return raw
    .split(",")
    .map((entry) => {
      const [email = "", ...role] = entry.split("=");
      return { email: email.trim().toLowerCase(), role: role.join("=").trim() };
    })
    .filter((persona) => persona.email.includes("@") && persona.role);
}

/**
 * The door signs in nobody else, so the identity is the mark. Read from the signed-in identity on every
 * request, never from a cookie, which a visitor could drop to get the Owner's forms back.
 */
export function isDemoVisitor(viewer: { email: string } | null | undefined): boolean {
  const email = demoDoorEmail();
  if (email === null || !viewer) return false;
  const mine = viewer.email.trim().toLowerCase();
  return mine === email || demoPersonas().some((persona) => persona.email === mine);
}

/** An Owner, unless they are the demo's visitor. */
export function maySetUp(viewer: { email: string; role: string } | null | undefined): boolean {
  return viewer?.role === "owner" && !isDemoVisitor(viewer);
}

export const DEMO_KEEPS_OFF =
  "The demo keeps this off. Everyone shares one demo, so people's status, keys, connections, sign-in, email, AI keys, products and the server stay as the demo set them.";

/** Per caller address, in this process. It bounds noise; it guards no secret. */
const presses = rateLimiter({ limit: 30, windowMs: 10 * 60 * 1000 });

export function demoDoorLimited(source: Request | HeaderBag, now: number = Date.now()): boolean {
  return presses.limited(limiterKey(clientIp(source)), now);
}

type DemoDoorResult = { ok: true; identity: IdentityRow; persona: boolean } | { ok: false; reason: "off" | "not_ready" };

/** `as` counts only when it is one of `demoPersonas()`; never anybody else. */
export async function signInDemoVisitor(db: Db, as?: string | null): Promise<DemoDoorResult> {
  const door = demoDoorEmail();
  if (!door) return { ok: false, reason: "off" };
  const chosen = as?.trim().toLowerCase();
  const email = chosen && demoPersonas().some((persona) => persona.email === chosen) ? chosen : door;
  const identity = await findByEmail(db, email);
  if (!identity || identity.kind !== "person" || identity.status !== "active") return { ok: false, reason: "not_ready" };
  const org = await getOrg(db, identity.orgId);
  // Otherwise the door could sign a visitor into a client org.
  if (!org || org.status !== "active" || org.kind !== "home") return { ok: false, reason: "not_ready" };
  await db.update(identities).set({ lastLoginAt: sql`now()` }).where(eq(identities.id, identity.id));
  return { ok: true, identity, persona: email !== door };
}
